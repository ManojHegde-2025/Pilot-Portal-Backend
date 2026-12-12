const test = require('node:test');
const assert = require('node:assert/strict');
const {
    ALLOWED_FLIGHT_STATUSES,
    buildFlightLogsQuery,
} = require('../utils/flightLogFilter');
const FlightLogs = require('../models/flightLogsModel');
const flightLogController = require('../controllers/flightLogController');

const USER_ID = 'user-123';

function matchesFilter(doc, filter) {
    if (filter.user_id && doc.user_id !== filter.user_id) return false;
    if (filter.flightStatus && doc.flightStatus !== filter.flightStatus) return false;

    if (filter.createdAt) {
        const createdMs = new Date(doc.createdAt).getTime();
        if (filter.createdAt.$gte && createdMs < filter.createdAt.$gte.getTime()) return false;
        if (filter.createdAt.$lte && createdMs > filter.createdAt.$lte.getTime()) return false;
    }

    if (filter.takeOffVoltage) {
        if (typeof doc.takeOffVoltage !== 'number' || Number.isNaN(doc.takeOffVoltage)) {
            return false;
        }
        if (
            filter.takeOffVoltage.$gte !== undefined &&
            doc.takeOffVoltage < filter.takeOffVoltage.$gte
        ) {
            return false;
        }
        if (
            filter.takeOffVoltage.$lte !== undefined &&
            doc.takeOffVoltage > filter.takeOffVoltage.$lte
        ) {
            return false;
        }
    }

    if (filter.landingVoltage) {
        if (typeof doc.landingVoltage !== 'number' || Number.isNaN(doc.landingVoltage)) {
            return false;
        }
        if (
            filter.landingVoltage.$gte !== undefined &&
            doc.landingVoltage < filter.landingVoltage.$gte
        ) {
            return false;
        }
        if (
            filter.landingVoltage.$lte !== undefined &&
            doc.landingVoltage > filter.landingVoltage.$lte
        ) {
            return false;
        }
    }

    return true;
}

test('schema enum matches ALLOWED_FLIGHT_STATUSES exactly', () => {
    const schemaEnum = FlightLogs.schema.path('flightStatus').enumValues;
    assert.deepEqual(ALLOWED_FLIGHT_STATUSES, schemaEnum);
});

test('unfiltered query preserves original user-scoped filter', () => {
    const { filter, error } = buildFlightLogsQuery(USER_ID, {});
    assert.equal(error, undefined);
    assert.deepEqual(filter, { user_id: USER_ID });
});

test('status filter validates against schema enum and rejects malformed values', () => {
    for (const status of ALLOWED_FLIGHT_STATUSES) {
        const { filter, error } = buildFlightLogsQuery(USER_ID, { status });
        assert.equal(error, undefined);
        assert.equal(filter.flightStatus, status);
    }

    const invalid = buildFlightLogsQuery(USER_ID, { status: 'Unknown Status' });
    assert.match(invalid.error, /Invalid flight status/);

    const injection = buildFlightLogsQuery(USER_ID, { status: { $ne: 'Crash' } });
    assert.match(injection.error, /Invalid status parameter/);
});

test('date range filtering handles inclusive boundaries and timezone offsets', () => {
    // Only fromDate
    const fromOnly = buildFlightLogsQuery(USER_ID, { fromDate: '2026-12-01' });
    assert.equal(fromOnly.error, undefined);
    assert.equal(fromOnly.filter.createdAt.$gte.toISOString(), '2026-12-01T00:00:00.000Z');
    assert.equal(fromOnly.filter.createdAt.$lte, undefined);

    // Only toDate
    const toOnly = buildFlightLogsQuery(USER_ID, { toDate: '2026-12-12' });
    assert.equal(toOnly.error, undefined);
    assert.equal(toOnly.filter.createdAt.$gte, undefined);
    assert.equal(toOnly.filter.createdAt.$lte.toISOString(), '2026-12-12T23:59:59.999Z');

    // Both dates with IST offset (-330 minutes)
    const istRange = buildFlightLogsQuery(USER_ID, {
        fromDate: '2026-12-12',
        toDate: '2026-12-12',
        tzOffset: '-330',
    });
    assert.equal(istRange.error, undefined);
    // 2026-12-12 00:00:00 IST == 2026-12-11T18:30:00.000Z
    assert.equal(istRange.filter.createdAt.$gte.toISOString(), '2026-12-11T18:30:00.000Z');
    // 2026-12-12 23:59:59.999 IST == 2026-12-12T18:29:59.999Z
    assert.equal(istRange.filter.createdAt.$lte.toISOString(), '2026-12-12T18:29:59.999Z');

    // Boundary matching check
    const earlyMorningIst = {
        user_id: USER_ID,
        createdAt: new Date('2026-12-11T19:00:00.000Z'), // 2026-12-12 00:30 AM IST
    };
    const lateNightIst = {
        user_id: USER_ID,
        createdAt: new Date('2026-12-12T18:29:59.999Z'), // 2026-12-12 23:59:59.999 IST
    };
    const outsideIst = {
        user_id: USER_ID,
        createdAt: new Date('2026-12-12T18:30:00.000Z'), // 2026-12-13 00:00:00 IST
    };
    assert.equal(matchesFilter(earlyMorningIst, istRange.filter), true);
    assert.equal(matchesFilter(lateNightIst, istRange.filter), true);
    assert.equal(matchesFilter(outsideIst, istRange.filter), false);
});

test('invalid date formats and reversed date ranges return validation errors', () => {
    assert.ok(buildFlightLogsQuery(USER_ID, { fromDate: '2026-02-30' }).error);
    assert.ok(buildFlightLogsQuery(USER_ID, { toDate: 'not-a-date' }).error);
    assert.ok(buildFlightLogsQuery(USER_ID, { fromDate: '2026-12-15', toDate: '2026-12-10' }).error);
    assert.ok(buildFlightLogsQuery(USER_ID, { tzOffset: '9999' }).error);
});

test('voltage range filtering handles single/both bounds, invalid inputs, and missing voltages', () => {
    const takeoffMinOnly = buildFlightLogsQuery(USER_ID, { takeoffMin: '21.5' });
    assert.equal(takeoffMinOnly.filter.takeOffVoltage.$gte, 21.5);
    assert.equal(takeoffMinOnly.filter.takeOffVoltage.$type, 'number');

    const takeoffMaxOnly = buildFlightLogsQuery(USER_ID, { takeoffMax: '25' });
    assert.equal(takeoffMaxOnly.filter.takeOffVoltage.$lte, 25);

    const bothVoltages = buildFlightLogsQuery(USER_ID, {
        takeoffMin: '21',
        takeoffMax: '25',
        landingMin: '18',
        landingMax: '23',
    });
    assert.equal(bothVoltages.error, undefined);

    const matchingDoc = {
        user_id: USER_ID,
        takeOffVoltage: 21,
        landingVoltage: 23,
    };
    const missingTakeoffDoc = {
        user_id: USER_ID,
        landingVoltage: 20,
    };
    const nullLandingDoc = {
        user_id: USER_ID,
        takeOffVoltage: 24,
        landingVoltage: null,
    };
    const outOfRangeDoc = {
        user_id: USER_ID,
        takeOffVoltage: 20.9,
        landingVoltage: 20,
    };

    assert.equal(matchesFilter(matchingDoc, bothVoltages.filter), true);
    assert.equal(matchesFilter(missingTakeoffDoc, bothVoltages.filter), false);
    assert.equal(matchesFilter(nullLandingDoc, bothVoltages.filter), false);
    assert.equal(matchesFilter(outOfRangeDoc, bothVoltages.filter), false);

    // Invalid numeric inputs & min > max
    assert.ok(buildFlightLogsQuery(USER_ID, { takeoffMin: 'abc' }).error);
    assert.ok(buildFlightLogsQuery(USER_ID, { landingMax: '-2' }).error);
    assert.ok(buildFlightLogsQuery(USER_ID, { takeoffMin: '25', takeoffMax: '21' }).error);
    assert.ok(buildFlightLogsQuery(USER_ID, { landingMin: '22', landingMax: '19' }).error);
    assert.ok(buildFlightLogsQuery(USER_ID, { takeoffMin: ['21', '22'] }).error);
});

test('combined filters apply AND logic across status, date, and both voltages', () => {
    const { filter, error } = buildFlightLogsQuery(USER_ID, {
        status: 'Safe flight \u2705',
        fromDate: '2026-12-01',
        toDate: '2026-12-12',
        takeoffMin: '21',
        takeoffMax: '25',
        landingMin: '18',
        landingMax: '23',
    });
    assert.equal(error, undefined);

    const records = [
        {
            _id: '1',
            user_id: USER_ID,
            flightStatus: 'Safe flight \u2705',
            createdAt: new Date('2026-12-05T10:00:00.000Z'),
            takeOffVoltage: 24.5,
            landingVoltage: 21.2,
        },
        {
            _id: '2',
            user_id: USER_ID,
            flightStatus: 'Crash \u274C',
            createdAt: new Date('2026-12-05T10:00:00.000Z'),
            takeOffVoltage: 24.5,
            landingVoltage: 21.2,
        },
        {
            _id: '3',
            user_id: 'other-user',
            flightStatus: 'Safe flight \u2705',
            createdAt: new Date('2026-12-05T10:00:00.000Z'),
            takeOffVoltage: 24.5,
            landingVoltage: 21.2,
        },
    ];

    const matched = records.filter((r) => matchesFilter(r, filter));
    assert.deepEqual(matched.map((r) => r._id), ['1']);
});

test('getFlightLogs controller executes query with AND filter and returns 400 on invalid params', async () => {
    const origFind = FlightLogs.find;
    let capturedFilter = null;
    let capturedSort = null;
    const mockDocs = [{ _id: 'log-1', user_id: USER_ID, flightStatus: 'Safe flight \u2705' }];

    FlightLogs.find = (filter) => {
        capturedFilter = filter;
        return {
            sort: async (sortObj) => {
                capturedSort = sortObj;
                return mockDocs;
            },
        };
    };

    try {
        // Valid filtered request
        let resStatus = null;
        let resBody = null;
        await flightLogController.getFlightLogs(
            {
                user: { _id: USER_ID },
                query: { status: 'Safe flight \u2705', takeoffMin: '11.5' },
            },
            {
                status(code) {
                    resStatus = code;
                    return this;
                },
                json(payload) {
                    resBody = payload;
                    return this;
                },
            }
        );

        assert.equal(resStatus, 200);
        assert.deepEqual(resBody, mockDocs);
        assert.equal(capturedFilter.user_id, USER_ID);
        assert.equal(capturedFilter.flightStatus, 'Safe flight \u2705');
        assert.deepEqual(capturedFilter.takeOffVoltage, { $type: 'number', $gte: 11.5 });
        assert.deepEqual(capturedSort, { createdAt: -1 });

        // Invalid range request should return 400 without hitting DB
        capturedFilter = null;
        resStatus = null;
        resBody = null;
        await flightLogController.getFlightLogs(
            {
                user: { _id: USER_ID },
                query: { landingMin: '24', landingMax: '18' },
            },
            {
                status(code) {
                    resStatus = code;
                    return this;
                },
                json(payload) {
                    resBody = payload;
                    return this;
                },
            }
        );
        assert.equal(resStatus, 400);
        assert.match(resBody.error, /landingMin cannot exceed landingMax/);
        assert.equal(capturedFilter, null);
    } finally {
        FlightLogs.find = origFind;
    }
});
