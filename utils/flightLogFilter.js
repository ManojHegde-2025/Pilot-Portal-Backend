const ALLOWED_FLIGHT_STATUSES = [
    'Safe flight \u2705',
    'Flight with damage(reparable) \u274E',
    'Safe landing but Prop broke \u2714\uFE0F',
    'fuselage or wing with prop broke \uD83D\uDEAB',
    'avionics damage \u203C\uFE0F',
    'Crash \u274C',
];

const STRICT_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STRICT_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

/**
 * Parse a query string value ensuring no arrays or nested objects (prevents query injection).
 */
function readScalarParam(query, key) {
    if (!query || !Object.prototype.hasOwnProperty.call(query, key)) {
        return { present: false, value: undefined };
    }
    const raw = query[key];
    if (raw === undefined || raw === null) {
        return { present: false, value: undefined };
    }
    if (typeof raw !== 'string') {
        return { present: true, error: `Invalid ${key} parameter format` };
    }
    const trimmed = raw.trim();
    if (trimmed === '') {
        return { present: false, value: undefined };
    }
    return { present: true, value: trimmed };
}

/**
 * Parse an optional timezone offset in minutes (matching JS Date.prototype.getTimezoneOffset()).
 */
function parseTimezoneOffset(query) {
    const param = readScalarParam(query, 'tzOffset');
    if (param.error) return { error: param.error };
    if (!param.present) return { offsetMinutes: 0 };

    if (!/^[+-]?\d+$/.test(param.value)) {
        return { error: 'Invalid tzOffset parameter' };
    }
    const parsed = Number(param.value);
    if (!Number.isInteger(parsed) || parsed < -840 || parsed > 840) {
        return { error: 'Invalid tzOffset parameter' };
    }
    return { offsetMinutes: parsed };
}

/**
 * Parse YYYY-MM-DD (or valid ISO datetime) into an inclusive UTC Date boundary.
 */
function parseDateBoundary(value, isEndOfDay, tzOffsetMinutes, paramName) {
    const dateMatch = STRICT_DATE_RE.exec(value);
    if (dateMatch) {
        const year = Number(dateMatch[1]);
        const month = Number(dateMatch[2]);
        const day = Number(dateMatch[3]);

        // Verify calendar date doesn't roll over (e.g., 2026-02-30)
        const probe = new Date(Date.UTC(year, month - 1, day));
        if (
            probe.getUTCFullYear() !== year ||
            probe.getUTCMonth() !== month - 1 ||
            probe.getUTCDate() !== day
        ) {
            return { error: `Invalid ${paramName} date` };
        }

        const utcMs = Date.UTC(
            year,
            month - 1,
            day,
            isEndOfDay ? 23 : 0,
            isEndOfDay ? 59 : 0,
            isEndOfDay ? 59 : 0,
            isEndOfDay ? 999 : 0
        );
        return { date: new Date(utcMs + tzOffsetMinutes * 60000) };
    }

    // Fallback for explicit ISO timestamps (e.g., 2026-12-01T10:00:00Z)
    const timestamp = Date.parse(value);
    if (Number.isNaN(timestamp)) {
        return { error: `Invalid ${paramName} format. Expected YYYY-MM-DD` };
    }
    return { date: new Date(timestamp) };
}

/**
 * Parse a non-negative finite voltage boundary.
 */
function parseVoltage(query, paramName) {
    const param = readScalarParam(query, paramName);
    if (param.error) return { error: param.error };
    if (!param.present) return { value: null };

    if (!STRICT_NUMBER_RE.test(param.value)) {
        return { error: `Invalid ${paramName} value. Must be a valid number` };
    }
    const num = Number(param.value);
    if (!Number.isFinite(num) || num < 0) {
        return { error: `Invalid ${paramName} value. Must be a non-negative number` };
    }
    return { value: num };
}

/**
 * Build a validated MongoDB filter query for GET /api/flight-logs.
 * Returns { filter } on success or { error } on validation failure.
 */
function buildFlightLogsQuery(userId, query = {}) {
    const filter = { user_id: userId };

    // 1. Flight status filter
    const statusParam = readScalarParam(query, 'status');
    if (statusParam.error) return { error: statusParam.error };
    if (statusParam.present) {
        if (!ALLOWED_FLIGHT_STATUSES.includes(statusParam.value)) {
            return { error: 'Invalid flight status filter' };
        }
        filter.flightStatus = statusParam.value;
    }

    // 2. Date range filter (createdAt)
    const tzResult = parseTimezoneOffset(query);
    if (tzResult.error) return { error: tzResult.error };

    const fromParam = readScalarParam(query, 'fromDate');
    if (fromParam.error) return { error: fromParam.error };

    const toParam = readScalarParam(query, 'toDate');
    if (toParam.error) return { error: toParam.error };

    let startDate = null;
    let endDate = null;

    if (fromParam.present) {
        const parsedFrom = parseDateBoundary(
            fromParam.value,
            false,
            tzResult.offsetMinutes,
            'fromDate'
        );
        if (parsedFrom.error) return { error: parsedFrom.error };
        startDate = parsedFrom.date;
    }

    if (toParam.present) {
        const parsedTo = parseDateBoundary(
            toParam.value,
            true,
            tzResult.offsetMinutes,
            'toDate'
        );
        if (parsedTo.error) return { error: parsedTo.error };
        endDate = parsedTo.date;
    }

    if (startDate && endDate && startDate > endDate) {
        return { error: 'fromDate cannot be later than toDate' };
    }

    if (startDate || endDate) {
        filter.createdAt = {};
        if (startDate) filter.createdAt.$gte = startDate;
        if (endDate) filter.createdAt.$lte = endDate;
    }

    // 3. Take-off voltage range filter (takeOffVoltage)
    const takeoffMin = parseVoltage(query, 'takeoffMin');
    if (takeoffMin.error) return { error: takeoffMin.error };

    const takeoffMax = parseVoltage(query, 'takeoffMax');
    if (takeoffMax.error) return { error: takeoffMax.error };

    if (
        takeoffMin.value !== null &&
        takeoffMax.value !== null &&
        takeoffMin.value > takeoffMax.value
    ) {
        return { error: 'takeoffMin cannot exceed takeoffMax' };
    }

    if (takeoffMin.value !== null || takeoffMax.value !== null) {
        filter.takeOffVoltage = { $type: 'number' };
        if (takeoffMin.value !== null) filter.takeOffVoltage.$gte = takeoffMin.value;
        if (takeoffMax.value !== null) filter.takeOffVoltage.$lte = takeoffMax.value;
    }

    // 4. Landing voltage range filter (landingVoltage)
    const landingMin = parseVoltage(query, 'landingMin');
    if (landingMin.error) return { error: landingMin.error };

    const landingMax = parseVoltage(query, 'landingMax');
    if (landingMax.error) return { error: landingMax.error };

    if (
        landingMin.value !== null &&
        landingMax.value !== null &&
        landingMin.value > landingMax.value
    ) {
        return { error: 'landingMin cannot exceed landingMax' };
    }

    if (landingMin.value !== null || landingMax.value !== null) {
        filter.landingVoltage = { $type: 'number' };
        if (landingMin.value !== null) filter.landingVoltage.$gte = landingMin.value;
        if (landingMax.value !== null) filter.landingVoltage.$lte = landingMax.value;
    }

    return { filter };
}

module.exports = {
    ALLOWED_FLIGHT_STATUSES,
    buildFlightLogsQuery,
};
