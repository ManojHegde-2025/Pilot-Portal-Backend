const FlightLogs = require('../models/flightLogsModel');
const {
    CLUB_TIMEZONE,
    parseStatsQuery,
    formatTotalHours,
    buildOverviewPipeline,
    buildAvailableYearsPipeline,
    deriveAvailableAcademicYears,
    buildPilotDetailPipeline,
    formatMonthlyActivity,
} = require('../utils/pilotStats');

/**
 * GET /api/pilot-stats/overview
 * Returns club-wide summary cards, ranked leaderboard, most active pilot,
 * and available academic years.
 */
exports.getPilotStatsOverview = async (req, res) => {
    const parsed = parseStatsQuery(req.query || {});
    if (parsed.error) {
        return res.status(400).json({ error: parsed.error });
    }

    try {
        const [overviewAgg, yearMonthBuckets] = await Promise.all([
            FlightLogs.aggregate(
                buildOverviewPipeline({
                    dateRange: parsed.dateRange,
                    sortBy: parsed.sortBy,
                })
            ),
            FlightLogs.aggregate(buildAvailableYearsPipeline()),
        ]);

        const facetResult = overviewAgg[0] || {};
        const rawSummary = (facetResult.summary && facetResult.summary[0]) || {
            totalFlights: 0,
            totalSeconds: 0,
            totalPilots: 0,
        };
        const rawLeaderboard = Array.isArray(facetResult.leaderboard)
            ? facetResult.leaderboard
            : [];
        const rawMostActive =
            (facetResult.mostActive && facetResult.mostActive[0]) || null;

        const leaderboard = rawLeaderboard.map((entry, index) => ({
            rank: index + 1,
            pilot: entry.pilot,
            totalFlights: entry.totalFlights,
            totalSeconds: entry.totalSeconds,
            totalHours: formatTotalHours(entry.totalSeconds),
            avgDurationSeconds: entry.avgDurationSeconds,
            longestFlightSeconds: entry.longestFlightSeconds,
            lastFlightAt: entry.lastFlightAt,
        }));

        const availableAcademicYears = deriveAvailableAcademicYears(
            yearMonthBuckets,
            parsed.currentAcademicYear
        );

        res.status(200).json({
            period: parsed.period,
            academicYear: parsed.academicYear,
            currentAcademicYear: parsed.currentAcademicYear,
            sortBy: parsed.sortBy,
            timezone: CLUB_TIMEZONE,
            dateSourceNote: 'Academic year and monthly grouping use createdAt in Asia/Kolkata.',
            availableAcademicYears,
            summary: {
                totalFlights: rawSummary.totalFlights || 0,
                totalSeconds: rawSummary.totalSeconds || 0,
                totalHours: formatTotalHours(rawSummary.totalSeconds || 0),
                totalPilots: rawSummary.totalPilots || 0,
                mostActivePilot: rawMostActive
                    ? {
                          pilot: rawMostActive.pilot,
                          totalFlights: rawMostActive.totalFlights,
                          totalSeconds: rawMostActive.totalSeconds,
                          totalHours: formatTotalHours(rawMostActive.totalSeconds),
                      }
                    : null,
            },
            leaderboard,
            pilots: leaderboard.map((entry) => entry.pilot),
        });
    } catch (err) {
        res.status(500).json({
            error: err.message || 'Failed to compute pilot statistics',
        });
    }
};

/**
 * GET /api/pilot-stats/pilot/:pilotName
 * Returns individual pilot statistics, aircraft category breakdown,
 * and ordered monthly activity.
 */
exports.getIndividualPilotStats = async (req, res) => {
    const rawPilotName = req.params.pilotName;
    const pilotName = typeof rawPilotName === 'string' ? rawPilotName.trim() : '';

    if (!pilotName) {
        return res.status(400).json({ error: 'Pilot name is required' });
    }

    const parsed = parseStatsQuery(req.query || {});
    if (parsed.error) {
        return res.status(400).json({ error: parsed.error });
    }

    try {
        const aggResult = await FlightLogs.aggregate(
            buildPilotDetailPipeline({
                pilotName,
                dateRange: parsed.dateRange,
            })
        );

        const facetResult = aggResult[0] || {};
        const totals = (facetResult.totals && facetResult.totals[0]) || {
            totalFlights: 0,
            totalSeconds: 0,
            avgDurationSeconds: 0,
            longestFlightSeconds: 0,
            lastFlightAt: null,
        };
        const aircraftBreakdown = Array.isArray(facetResult.aircraftBreakdown)
            ? facetResult.aircraftBreakdown.map((item) => ({
                  category: item.category,
                  flights: item.flights,
                  totalSeconds: item.totalSeconds,
                  totalHours: formatTotalHours(item.totalSeconds),
              }))
            : [];
        const rawMonthly = Array.isArray(facetResult.monthlyActivity)
            ? facetResult.monthlyActivity
            : [];

        const monthlyActivity = formatMonthlyActivity(
            rawMonthly,
            parsed.period,
            parsed.academicYear
        );

        res.status(200).json({
            pilot: pilotName,
            period: parsed.period,
            academicYear: parsed.academicYear,
            timezone: CLUB_TIMEZONE,
            stats: {
                totalFlights: totals.totalFlights || 0,
                totalSeconds: totals.totalSeconds || 0,
                totalHours: formatTotalHours(totals.totalSeconds || 0),
                avgDurationSeconds: totals.avgDurationSeconds || 0,
                longestFlightSeconds: totals.longestFlightSeconds || 0,
                lastFlightAt: totals.lastFlightAt || null,
            },
            aircraftBreakdown,
            monthlyActivity,
        });
    } catch (err) {
        res.status(500).json({
            error: err.message || 'Failed to compute individual pilot statistics',
        });
    }
};
