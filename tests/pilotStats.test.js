const test = require('node:test');
const assert = require('node:assert/strict');
const {
    getAcademicYearForDate,
    getAcademicYearBounds,
    parseStatsQuery,
    deriveAvailableAcademicYears,
    formatMonthlyActivity,
    buildEligibleFlightsStages,
    buildOverviewPipeline,
    buildPilotDetailPipeline,
} = require('../utils/pilotStats');
const { ALLOWED_FLIGHT_STATUSES } = require('../utils/flightLogFilter');

test('getAcademicYearForDate follows June-May boundaries in Asia/Kolkata', () => {
    // May 31, 2026 23:59 IST == May 31, 2026 18:29 UTC -> 2025-2026
    assert.equal(getAcademicYearForDate(new Date('2026-05-31T18:29:59.999Z')), '2025-2026');

    // June 1, 2026 00:00 IST == May 31, 2026 18:30 UTC -> 2026-2027
    assert.equal(getAcademicYearForDate(new Date('2026-05-31T18:30:00.000Z')), '2026-2027');

    // May 31, 2027 23:59 IST == May 31, 2027 18:29 UTC -> 2026-2027
    assert.equal(getAcademicYearForDate(new Date('2027-05-31T18:29:59.999Z')), '2026-2027');

    // June 1, 2027 00:00 IST == May 31, 2027 18:30 UTC -> 2027-2028
    assert.equal(getAcademicYearForDate(new Date('2027-05-31T18:30:00.000Z')), '2027-2028');
});

test('getAcademicYearBounds validates format and returns exact IST UTC bounds', () => {
    const valid = getAcademicYearBounds('2026-2027');
    assert.equal(valid.error, undefined);
    assert.equal(valid.startDate.toISOString(), '2026-05-31T18:30:00.000Z');
    assert.equal(valid.endDate.toISOString(), '2027-05-31T18:29:59.999Z');

    assert.ok(getAcademicYearBounds('2026-2028').error);
    assert.ok(getAcademicYearBounds('invalid').error);
});

test('parseStatsQuery validates period, sortBy, and defaults academicYear', () => {
    const now = new Date('2026-12-22T03:30:00.000Z'); // Dec 22, 2026 IST -> 2026-2027

    const allDefault = parseStatsQuery({}, now);
    assert.equal(allDefault.error, undefined);
    assert.equal(allDefault.period, 'all');
    assert.equal(allDefault.sortBy, 'hours');
    assert.equal(allDefault.academicYear, null);
    assert.equal(allDefault.currentAcademicYear, '2026-2027');

    const academicDefault = parseStatsQuery({ period: 'academic', sortBy: 'flights' }, now);
    assert.equal(academicDefault.error, undefined);
    assert.equal(academicDefault.period, 'academic');
    assert.equal(academicDefault.sortBy, 'flights');
    assert.equal(academicDefault.academicYear, '2026-2027');
    assert.ok(academicDefault.dateRange.startDate instanceof Date);

    assert.ok(parseStatsQuery({ period: 'monthly' }, now).error);
    assert.ok(parseStatsQuery({ sortBy: 'unknown' }, now).error);
    assert.ok(parseStatsQuery({ period: 'academic', academicYear: '2026-2029' }, now).error);
});

test('buildEligibleFlightsStages includes all 6 statuses, validates durations, trims pilot, and ignores user_id/coPilot', () => {
    const stages = buildEligibleFlightsStages();
    const initialMatch = stages[0].$match;
    const addFields = stages[1].$addFields;
    const postMatch = stages[2].$match;

    assert.deepEqual(initialMatch.flightStatus.$in, ALLOWED_FLIGHT_STATUSES);
    assert.equal(initialMatch.user_id, undefined);
    assert.equal(initialMatch.coPilot, undefined);
    assert.deepEqual(initialMatch.min, { $type: 'number', $gte: 0 });
    assert.deepEqual(initialMatch.sec, { $type: 'number', $gte: 0, $lt: 60 });

    assert.deepEqual(addFields.normalizedPilot, { $trim: { input: '$pilot' } });
    assert.deepEqual(addFields.durationSeconds, {
        $add: [{ $multiply: ['$min', 60] }, '$sec'],
    });
    assert.deepEqual(postMatch.normalizedPilot, { $ne: '' });
    assert.deepEqual(postMatch.durationSeconds, { $gt: 0 });
});

test('buildOverviewPipeline and buildPilotDetailPipeline structure facets and deterministic sorting', () => {
    const overview = buildOverviewPipeline({ sortBy: 'avgDuration' });
    const facet = overview[overview.length - 1].$facet;
    assert.ok(facet.summary);
    assert.ok(facet.leaderboard);
    assert.ok(facet.mostActive);

    const sortStage = facet.leaderboard[facet.leaderboard.length - 1].$sort;
    assert.deepEqual(sortStage, {
        avgDurationSeconds: -1,
        totalSeconds: -1,
        totalFlights: -1,
        pilot: 1,
    });

    const detail = buildPilotDetailPipeline({ pilotName: '  Pradeep  ' });
    const pilotMatch = detail[3].$match;
    assert.equal(pilotMatch.normalizedPilot, 'Pradeep');
    const detailFacet = detail[4].$facet;
    assert.ok(detailFacet.totals);
    assert.ok(detailFacet.aircraftBreakdown);
    assert.ok(detailFacet.monthlyActivity);
});

test('deriveAvailableAcademicYears and formatMonthlyActivity order June-May and All-Time properly', () => {
    const years = deriveAvailableAcademicYears(
        [
            { year: 2025, month: 5 }, // 2024-2025
            { year: 2025, month: 6 }, // 2025-2026
            { year: 2026, month: 12 }, // 2026-2027
        ],
        '2026-2027'
    );
    assert.deepEqual(years, ['2026-2027', '2025-2026', '2024-2025']);

    const academicMonthly = formatMonthlyActivity(
        [
            { year: 2026, month: 7, flights: 2, totalSeconds: 600 },
            { year: 2027, month: 2, flights: 1, totalSeconds: 300 },
        ],
        'academic',
        '2026-2027'
    );
    assert.equal(academicMonthly.length, 12);
    assert.equal(academicMonthly[0].label, 'Jun 26');
    assert.equal(academicMonthly[1].label, 'Jul 26');
    assert.equal(academicMonthly[1].flights, 2);
    assert.equal(academicMonthly[8].label, 'Feb 27');
    assert.equal(academicMonthly[8].flights, 1);
    assert.equal(academicMonthly[11].label, 'May 27');

    const allTimeMonthly = formatMonthlyActivity(
        [
            { year: 2026, month: 12, flights: 3, totalSeconds: 900 },
            { year: 2026, month: 10, flights: 1, totalSeconds: 200 },
        ],
        'all',
        null,
        new Date('2026-12-22T03:30:00.000Z')
    );
    assert.deepEqual(
        allTimeMonthly.map((m) => m.key),
        ['2026-10', '2026-11', '2026-12']
    );
    assert.equal(allTimeMonthly[1].flights, 0);
});

test('pilotStatsController handles empty database, 400 validation, and route auth protection', async () => {
    const express = require('express');
    const http = require('node:http');
    const FlightLogs = require('../models/flightLogsModel');
    const pilotStatsRoutes = require('../routes/pilotStatsRoutes');
    const {
        getPilotStatsOverview,
        getIndividualPilotStats,
    } = require('../controllers/pilotStatsController');

    const origAggregate = FlightLogs.aggregate;
    FlightLogs.aggregate = async () => [];

    const makeRes = () => {
        const res = {
            statusCode: 200,
            body: null,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(payload) {
                this.body = payload;
                return this;
            },
        };
        return res;
    };

    try {
        // Empty overview
        const emptyRes = makeRes();
        await getPilotStatsOverview({ query: {} }, emptyRes);
        assert.equal(emptyRes.statusCode, 200);
        assert.equal(emptyRes.body.summary.totalFlights, 0);
        assert.equal(emptyRes.body.summary.totalHours, 0);
        assert.equal(emptyRes.body.summary.totalPilots, 0);
        assert.equal(emptyRes.body.summary.mostActivePilot, null);
        assert.deepEqual(emptyRes.body.leaderboard, []);

        // Invalid query returns 400
        const badRes = makeRes();
        await getPilotStatsOverview({ query: { sortBy: 'invalid' } }, badRes);
        assert.equal(badRes.statusCode, 400);

        // Empty pilot detail
        const pilotRes = makeRes();
        await getIndividualPilotStats({ params: { pilotName: 'Pradeep' }, query: { period: 'academic', academicYear: '2026-2027' } }, pilotRes);
        assert.equal(pilotRes.statusCode, 200);
        assert.equal(pilotRes.body.pilot, 'Pradeep');
        assert.equal(pilotRes.body.stats.totalFlights, 0);
        assert.equal(pilotRes.body.monthlyActivity.length, 12);

        // Express router enforces reqAuth (401 without token)
        const app = express();
        app.use('/api/pilot-stats', pilotStatsRoutes);
        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, resolve));
        const { port } = server.address();

        try {
            const unauthResp = await fetch(`http://127.0.0.1:${port}/api/pilot-stats/overview`);
            assert.equal(unauthResp.status, 401);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    } finally {
        FlightLogs.aggregate = origAggregate;
    }
});
