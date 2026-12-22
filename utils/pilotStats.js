const { ALLOWED_FLIGHT_STATUSES } = require('./flightLogFilter');

const CLUB_TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MINUTES = 330;
const ACADEMIC_YEAR_RE = /^(\d{4})-(\d{4})$/;
const ALLOWED_PERIODS = ['all', 'academic'];
const ALLOWED_SORT_BY = ['hours', 'flights', 'avgDuration', 'longestFlight'];

const MONTH_SHORT_NAMES = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/**
 * Convert a UTC Date into IST calendar components (year, month 1-12, day).
 */
function getIstDateParts(date = new Date()) {
    const istDate = new Date(date.getTime() + IST_OFFSET_MINUTES * 60000);
    return {
        year: istDate.getUTCFullYear(),
        month: istDate.getUTCMonth() + 1,
        day: istDate.getUTCDate(),
    };
}

/**
 * Return the June-May academic year label (e.g. "2026-2027") for a given Date in IST.
 */
function getAcademicYearForDate(date = new Date()) {
    const { year, month } = getIstDateParts(date);
    const startYear = month >= 6 ? year : year - 1;
    return `${startYear}-${startYear + 1}`;
}

/**
 * Return the current June-May academic year label in IST.
 */
function getCurrentAcademicYear(now = new Date()) {
    return getAcademicYearForDate(now);
}

/**
 * Parse "YYYY-YYYY" into inclusive UTC Date boundaries representing
 * June 1 00:00:00.000 IST through May 31 23:59:59.999 IST.
 */
function getAcademicYearBounds(academicYear) {
    if (typeof academicYear !== 'string') {
        return { error: 'Invalid academicYear format. Expected YYYY-YYYY' };
    }
    const trimmed = academicYear.trim();
    const match = ACADEMIC_YEAR_RE.exec(trimmed);
    if (!match) {
        return { error: 'Invalid academicYear format. Expected YYYY-YYYY' };
    }

    const startYear = Number(match[1]);
    const endYear = Number(match[2]);
    if (endYear !== startYear + 1 || startYear < 2000 || startYear > 2100) {
        return { error: 'Invalid academicYear range. Expected consecutive years (e.g. 2026-2027)' };
    }

    const startUtcMs = Date.UTC(startYear, 5, 1, 0, 0, 0, 0) - IST_OFFSET_MINUTES * 60000;
    const endUtcMs = Date.UTC(endYear, 4, 31, 23, 59, 59, 999) - IST_OFFSET_MINUTES * 60000;

    return {
        academicYear: trimmed,
        startYear,
        endYear,
        startDate: new Date(startUtcMs),
        endDate: new Date(endUtcMs),
    };
}

/**
 * Validate and normalize query parameters for pilot statistics endpoints.
 */
function parseStatsQuery(query = {}, now = new Date()) {
    const rawPeriod = query.period !== undefined ? String(query.period).trim() : 'all';
    const period = rawPeriod === '' ? 'all' : rawPeriod;
    if (!ALLOWED_PERIODS.includes(period)) {
        return { error: 'Invalid period parameter. Expected "all" or "academic"' };
    }

    const rawSortBy = query.sortBy !== undefined ? String(query.sortBy).trim() : 'hours';
    const sortBy = rawSortBy === '' ? 'hours' : rawSortBy;
    if (!ALLOWED_SORT_BY.includes(sortBy)) {
        return {
            error: 'Invalid sortBy parameter. Expected hours, flights, avgDuration, or longestFlight',
        };
    }

    const currentAcademicYear = getCurrentAcademicYear(now);
    let academicYear = null;
    let dateRange = null;

    if (period === 'academic') {
        const rawYear =
            query.academicYear !== undefined ? String(query.academicYear).trim() : '';
        const targetYear = rawYear === '' ? currentAcademicYear : rawYear;
        const bounds = getAcademicYearBounds(targetYear);
        if (bounds.error) {
            return { error: bounds.error };
        }
        academicYear = bounds.academicYear;
        dateRange = { startDate: bounds.startDate, endDate: bounds.endDate };
    }

    return {
        period,
        sortBy,
        academicYear,
        currentAcademicYear,
        dateRange,
    };
}

/**
 * Format total seconds into a decimal hours value (2 decimal places) and readable label.
 */
function formatTotalHours(totalSeconds) {
    const safeSeconds = Number.isFinite(totalSeconds) && totalSeconds > 0 ? totalSeconds : 0;
    const hours = Math.round((safeSeconds / 3600) * 100) / 100;
    return hours;
}

/**
 * Return deterministic MongoDB $sort stage for leaderboard ranking categories.
 */
function getLeaderboardSortStage(sortBy) {
    switch (sortBy) {
        case 'flights':
            return { totalFlights: -1, totalSeconds: -1, avgDurationSeconds: -1, pilot: 1 };
        case 'avgDuration':
            return { avgDurationSeconds: -1, totalSeconds: -1, totalFlights: -1, pilot: 1 };
        case 'longestFlight':
            return { longestFlightSeconds: -1, totalSeconds: -1, totalFlights: -1, pilot: 1 };
        case 'hours':
        default:
            return { totalSeconds: -1, totalFlights: -1, longestFlightSeconds: -1, pilot: 1 };
    }
}

/**
 * Build shared MongoDB aggregation stages for valid, completed post-flight records.
 * Note: FlightLogs currently has no dedicated flightDate field, so createdAt is used
 * as the historical date reference via $ifNull(['$flightDate', '$createdAt']).
 */
function buildEligibleFlightsStages(dateRange = null) {
    const postNormalizeMatch = {
        normalizedPilot: { $ne: '' },
        durationSeconds: { $gt: 0 },
    };

    if (dateRange && dateRange.startDate && dateRange.endDate) {
        postNormalizeMatch.effectiveDate = {
            $gte: dateRange.startDate,
            $lte: dateRange.endDate,
        };
    }

    return [
        {
            $match: {
                flightStatus: { $in: ALLOWED_FLIGHT_STATUSES },
                min: { $type: 'number', $gte: 0 },
                sec: { $type: 'number', $gte: 0, $lt: 60 },
                pilot: { $type: 'string' },
                createdAt: { $type: 'date' },
            },
        },
        {
            $addFields: {
                normalizedPilot: { $trim: { input: '$pilot' } },
                durationSeconds: {
                    $add: [{ $multiply: ['$min', 60] }, '$sec'],
                },
                effectiveDate: { $ifNull: ['$flightDate', '$createdAt'] },
            },
        },
        {
            $match: postNormalizeMatch,
        },
    ];
}

/**
 * Build aggregation pipeline for club-wide overview, leaderboard, and most active pilot.
 */
function buildOverviewPipeline({ dateRange = null, sortBy = 'hours' } = {}) {
    return [
        ...buildEligibleFlightsStages(dateRange),
        {
            $facet: {
                summary: [
                    {
                        $group: {
                            _id: null,
                            totalFlights: { $sum: 1 },
                            totalSeconds: { $sum: '$durationSeconds' },
                            pilots: { $addToSet: '$normalizedPilot' },
                        },
                    },
                    {
                        $project: {
                            _id: 0,
                            totalFlights: 1,
                            totalSeconds: 1,
                            totalPilots: { $size: '$pilots' },
                        },
                    },
                ],
                leaderboard: [
                    {
                        $group: {
                            _id: '$normalizedPilot',
                            totalFlights: { $sum: 1 },
                            totalSeconds: { $sum: '$durationSeconds' },
                            avgDurationSeconds: { $avg: '$durationSeconds' },
                            longestFlightSeconds: { $max: '$durationSeconds' },
                            lastFlightAt: { $max: '$effectiveDate' },
                        },
                    },
                    {
                        $project: {
                            _id: 0,
                            pilot: '$_id',
                            totalFlights: 1,
                            totalSeconds: 1,
                            avgDurationSeconds: { $round: ['$avgDurationSeconds', 0] },
                            longestFlightSeconds: 1,
                            lastFlightAt: 1,
                        },
                    },
                    { $sort: getLeaderboardSortStage(sortBy) },
                ],
                mostActive: [
                    {
                        $group: {
                            _id: '$normalizedPilot',
                            totalFlights: { $sum: 1 },
                            totalSeconds: { $sum: '$durationSeconds' },
                        },
                    },
                    { $sort: { totalFlights: -1, totalSeconds: -1, _id: 1 } },
                    { $limit: 1 },
                    {
                        $project: {
                            _id: 0,
                            pilot: '$_id',
                            totalFlights: 1,
                            totalSeconds: 1,
                        },
                    },
                ],
            },
        },
    ];
}

/**
 * Build aggregation pipeline to discover distinct year/month pairs present in eligible records.
 */
function buildAvailableYearsPipeline() {
    return [
        ...buildEligibleFlightsStages(null),
        {
            $group: {
                _id: {
                    year: { $year: { date: '$effectiveDate', timezone: CLUB_TIMEZONE } },
                    month: { $month: { date: '$effectiveDate', timezone: CLUB_TIMEZONE } },
                },
            },
        },
        {
            $project: {
                _id: 0,
                year: '$_id.year',
                month: '$_id.month',
            },
        },
    ];
}

/**
 * Convert raw { year, month } buckets from MongoDB into sorted academic year labels.
 */
function deriveAvailableAcademicYears(yearMonthBuckets = [], currentAcademicYear) {
    const yearsSet = new Set();
    if (currentAcademicYear) {
        yearsSet.add(currentAcademicYear);
    }

    for (const bucket of yearMonthBuckets) {
        if (!bucket || typeof bucket.year !== 'number' || typeof bucket.month !== 'number') {
            continue;
        }
        const startYear = bucket.month >= 6 ? bucket.year : bucket.year - 1;
        yearsSet.add(`${startYear}-${startYear + 1}`);
    }

    return Array.from(yearsSet).sort((a, b) => b.localeCompare(a));
}

/**
 * Build aggregation pipeline for an individual pilot's statistics, monthly activity,
 * and aircraft category breakdown.
 */
function buildPilotDetailPipeline({ pilotName, dateRange = null } = {}) {
    const normalizedName = typeof pilotName === 'string' ? pilotName.trim() : '';

    return [
        ...buildEligibleFlightsStages(dateRange),
        {
            $match: {
                normalizedPilot: normalizedName,
            },
        },
        {
            $facet: {
                totals: [
                    {
                        $group: {
                            _id: null,
                            totalFlights: { $sum: 1 },
                            totalSeconds: { $sum: '$durationSeconds' },
                            avgDurationSeconds: { $avg: '$durationSeconds' },
                            longestFlightSeconds: { $max: '$durationSeconds' },
                            lastFlightAt: { $max: '$effectiveDate' },
                        },
                    },
                    {
                        $project: {
                            _id: 0,
                            totalFlights: 1,
                            totalSeconds: 1,
                            avgDurationSeconds: { $round: ['$avgDurationSeconds', 0] },
                            longestFlightSeconds: 1,
                            lastFlightAt: 1,
                        },
                    },
                ],
                aircraftBreakdown: [
                    {
                        $group: {
                            _id: { $ifNull: ['$aircraftCategory', 'Fixed-Wing'] },
                            flights: { $sum: 1 },
                            totalSeconds: { $sum: '$durationSeconds' },
                        },
                    },
                    {
                        $project: {
                            _id: 0,
                            category: '$_id',
                            flights: 1,
                            totalSeconds: 1,
                        },
                    },
                    { $sort: { flights: -1, totalSeconds: -1, category: 1 } },
                ],
                monthlyActivity: [
                    {
                        $group: {
                            _id: {
                                year: { $year: { date: '$effectiveDate', timezone: CLUB_TIMEZONE } },
                                month: { $month: { date: '$effectiveDate', timezone: CLUB_TIMEZONE } },
                            },
                            flights: { $sum: 1 },
                            totalSeconds: { $sum: '$durationSeconds' },
                        },
                    },
                    {
                        $project: {
                            _id: 0,
                            year: '$_id.year',
                            month: '$_id.month',
                            flights: 1,
                            totalSeconds: 1,
                        },
                    },
                    { $sort: { year: 1, month: 1 } },
                ],
            },
        },
    ];
}

/**
 * Format monthly activity series:
 * - Academic year: fixed 12-month June-May series with zero-filled gaps.
 * - All-time: continuous chronological series from earliest recorded month through
 *   latest/current month in IST (or current academic year when empty), zero-filled.
 */
function formatMonthlyActivity(rawMonthly = [], period = 'all', academicYear = null, now = new Date()) {
    const byKey = new Map();
    for (const item of rawMonthly) {
        if (!item || typeof item.year !== 'number' || typeof item.month !== 'number') {
            continue;
        }
        const key = `${item.year}-${String(item.month).padStart(2, '0')}`;
        byKey.set(key, {
            year: item.year,
            month: item.month,
            flights: item.flights || 0,
            totalSeconds: item.totalSeconds || 0,
        });
    }

    if (period === 'academic' && academicYear) {
        const bounds = getAcademicYearBounds(academicYear);
        if (!bounds.error) {
            const series = [];
            for (let offset = 0; offset < 12; offset += 1) {
                const monthIndex0 = (5 + offset) % 12; // 5 = June
                const year = offset < 7 ? bounds.startYear : bounds.endYear;
                const month = monthIndex0 + 1;
                const key = `${year}-${String(month).padStart(2, '0')}`;
                const found = byKey.get(key);
                series.push({
                    key,
                    year,
                    month,
                    label: `${MONTH_SHORT_NAMES[monthIndex0]} ${String(year).slice(-2)}`,
                    flights: found ? found.flights : 0,
                    totalSeconds: found ? found.totalSeconds : 0,
                });
            }
            return series;
        }
    }

    const sortedKeys = Array.from(byKey.keys()).sort((a, b) => a.localeCompare(b));
    if (sortedKeys.length === 0) {
        const fallbackYear = getCurrentAcademicYear(now);
        return formatMonthlyActivity([], 'academic', fallbackYear, now);
    }

    const first = byKey.get(sortedKeys[0]);
    const last = byKey.get(sortedKeys[sortedKeys.length - 1]);
    const currentIst = getIstDateParts(now);

    const startTotalMonths = first.year * 12 + (first.month - 1);
    const endTotalMonths = Math.max(
        last.year * 12 + (last.month - 1),
        currentIst.year * 12 + (currentIst.month - 1)
    );

    const series = [];
    for (let m = startTotalMonths; m <= endTotalMonths; m += 1) {
        const year = Math.floor(m / 12);
        const month = (m % 12) + 1;
        const key = `${year}-${String(month).padStart(2, '0')}`;
        const found = byKey.get(key);
        series.push({
            key,
            year,
            month,
            label: `${MONTH_SHORT_NAMES[month - 1]} ${String(year).slice(-2)}`,
            flights: found ? found.flights : 0,
            totalSeconds: found ? found.totalSeconds : 0,
        });
    }

    return series;
}

module.exports = {
    CLUB_TIMEZONE,
    ALLOWED_PERIODS,
    ALLOWED_SORT_BY,
    getIstDateParts,
    getAcademicYearForDate,
    getCurrentAcademicYear,
    getAcademicYearBounds,
    parseStatsQuery,
    formatTotalHours,
    getLeaderboardSortStage,
    buildEligibleFlightsStages,
    buildOverviewPipeline,
    buildAvailableYearsPipeline,
    deriveAvailableAcademicYears,
    buildPilotDetailPipeline,
    formatMonthlyActivity,
};
