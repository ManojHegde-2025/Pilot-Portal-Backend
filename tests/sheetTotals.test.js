const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');

const FlightLogs = require('../models/flightLogsModel');
const { createFlightLog } = require('../controllers/flightLogController');
const { parseSheetTimeFraction, formatDurationString, updateSingleCellTotal } = require('../utils/sheetTotals');

function createMockSheets(initialGetValues = []) {
    const calls = {
        get: [],
        update: [],
        clear: [],
        append: [],
    };

    const sheets = {
        spreadsheets: {
            values: {
                get: async (params) => {
                    calls.get.push(params);
                    const values = typeof initialGetValues === 'function'
                        ? initialGetValues(params)
                        : initialGetValues;
                    return { data: { values } };
                },
                update: async (params) => {
                    calls.update.push(params);
                    return { data: {} };
                },
                clear: async (params) => {
                    calls.clear.push(params);
                    return { data: {} };
                },
                append: async (params) => {
                    calls.append.push(params);
                    return { data: {} };
                },
            },
        },
    };

    return { sheets, calls };
}

test('parseSheetTimeFraction handles numbers, time strings, and empty values', () => {
    assert.equal(parseSheetTimeFraction(undefined), 0);
    assert.equal(parseSheetTimeFraction(null), 0);
    assert.equal(parseSheetTimeFraction(''), 0);
    assert.equal(parseSheetTimeFraction(0.0125), 0.0125);
    assert.equal(parseSheetTimeFraction('0.0125'), 0.0125);
    assert.ok(Math.abs(parseSheetTimeFraction('00:05:25') - (325 / 86400)) < 1e-12);
    assert.ok(Math.abs(parseSheetTimeFraction('05:25') - (325 / 86400)) < 1e-12);
    assert.equal(parseSheetTimeFraction('invalid'), 0);
});

test('formatDurationString converts day fractions to HH:MM:SS including >24h totals', () => {
    assert.equal(formatDurationString(0), '00:00:00');
    assert.equal(formatDurationString(325 / 86400), '00:05:25');
    assert.equal(formatDurationString(1122 / 86400), '00:18:42');
    assert.equal(formatDurationString(90061 / 86400), '25:01:01');
});

test('updateSingleCellTotal initializes empty cell when sheet has no existing totals', async () => {
    const { sheets, calls } = createMockSheets([]);
    const added = 120 / 86400;

    const result = await updateSingleCellTotal(sheets, {
        spreadsheetId: 'sheet-1',
        sheetName: 'Vivek',
        col: 'I',
        startRow: 4,
        timeFraction: added,
    });

    assert.ok(Math.abs(result - added) < 1e-12);
    assert.equal(calls.get.length, 1);
    assert.equal(calls.get[0].range, 'Vivek!I4:I');
    assert.equal(calls.get[0].valueRenderOption, 'UNFORMATTED_VALUE');
    assert.equal(calls.update.length, 1);
    assert.equal(calls.update[0].range, 'Vivek!I4');
    assert.equal(calls.update[0].resource.values[0][0], '00:02:00');
    assert.equal(calls.clear.length, 0);
});

test('updateSingleCellTotal adds to existing single-cell total without clearing', async () => {
    const existing = 600 / 86400;
    const added = 180 / 86400;
    const { sheets, calls } = createMockSheets([[existing]]);

    const result = await updateSingleCellTotal(sheets, {
        spreadsheetId: 'sheet-1',
        sheetName: 'Vivek',
        col: 'D',
        startRow: 4,
        timeFraction: added,
    });

    assert.ok(Math.abs(result - (existing + added)) < 1e-12);
    assert.equal(calls.update.length, 1);
    assert.equal(calls.update[0].range, 'Vivek!D4');
    assert.equal(calls.clear.length, 0);
});

test('updateSingleCellTotal migrates legacy multi-row totals from last row and clears old rows below', async () => {
    const row4 = 325 / 86400;
    const row5 = 930 / 86400;
    const row6 = 1122 / 86400;
    const added = 60 / 86400;
    const { sheets, calls } = createMockSheets([[row4], [row5], [row6]]);

    const result = await updateSingleCellTotal(sheets, {
        spreadsheetId: 'sheet-1',
        sheetName: 'Vivek',
        col: 'D',
        startRow: 4,
        timeFraction: added,
    });

    assert.ok(Math.abs(result - (row6 + added)) < 1e-12);
    assert.equal(calls.update[0].range, 'Vivek!D4');
    assert.equal(calls.update[0].resource.values[0][0], '00:19:42');
    assert.equal(calls.clear.length, 1);
    assert.equal(calls.clear[0].range, 'Vivek!D5:D');
});

test('createFlightLog writes single-cell totals to D4/I4 and H2 while keeping column G cycles formula', async () => {
    const origCreate = FlightLogs.create;
    const origGoogleAuth = google.auth.GoogleAuth;
    const origSheets = google.sheets;

    const { sheets, calls } = createMockSheets((params) => {
        if (params.range.endsWith('!D4:D')) {
            return [[300 / 86400]];
        }
        if (params.range.endsWith('!H2:H')) {
            return [[150 / 86400], [304 / 86400]];
        }
        return [];
    });

    FlightLogs.create = async (doc) => ({ _id: 'log-1', ...doc });
    google.auth.GoogleAuth = function MockAuth() {};
    google.sheets = () => sheets;

    try {
        const makeRes = () => ({
            statusCode: null,
            body: null,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(payload) {
                this.body = payload;
                return this;
            },
        });

        // Fixed-Wing
        const resFixed = makeRes();
        await createFlightLog({
            user: { _id: 'user-1' },
            body: {
                aircraftCategory: 'Fixed-Wing',
                pilot: 'Vivek',
                flightNumber: 1,
                flightStatus: 'Completed',
                coPilot: 'Ashik',
                min: 2,
                sec: 30,
                batteryNumber: 'AC-B-01',
                takeOffVoltage: 13,
                landingVoltage: 11.5,
                wind: 5,
                windUnit: 'kt',
                windDirection: 'N',
                description: 'Test flight',
            },
        }, resFixed);

        assert.equal(resFixed.statusCode, 200);
        assert.equal(calls.append[0].range, 'Vivek!A:C');
        assert.equal(calls.append[0].resource.values[0].length, 3);
        assert.equal(calls.update[0].range, 'Vivek!D4');
        assert.equal(calls.update[0].resource.values[0][0], '00:07:30');

        assert.equal(calls.append[1].range, 'AC-B-01!A:G');
        assert.equal(calls.append[1].resource.values[0].length, 7);
        assert.equal(calls.append[1].resource.values[0][6], '=N(INDIRECT("G"&(ROW()-1))) + 1');
        assert.equal(calls.update[1].range, 'AC-B-01!H2');
        assert.equal(calls.update[1].resource.values[0][0], '00:07:34');
        assert.equal(calls.clear[0].range, 'AC-B-01!H3:H');

        // Multirotor
        calls.append.length = 0;
        calls.update.length = 0;
        calls.clear.length = 0;

        const resMulti = makeRes();
        await createFlightLog({
            user: { _id: 'user-1' },
            body: {
                aircraftCategory: 'Multirotor',
                pilot: 'Vivek',
                flightNumber: 2,
                flightStatus: 'Completed',
                coPilot: 'Ashik',
                min: 1,
                sec: 15,
                batteryNumber: 'AC-B-02',
                takeOffVoltage: 13,
                landingVoltage: 11.8,
                wind: 0,
                windUnit: 'kt',
                windDirection: 'Calm',
                description: 'Hover test',
            },
        }, resMulti);

        assert.equal(resMulti.statusCode, 200);
        assert.equal(calls.append[0].range, 'Vivek!F:H');
        assert.equal(calls.update[0].range, 'Vivek!I4');
        assert.equal(calls.update[0].resource.values[0][0], '00:01:15');
        assert.equal(calls.append[1].range, 'AC-B-02!A:G');
        assert.equal(calls.update[1].range, 'AC-B-02!H2');
    } finally {
        FlightLogs.create = origCreate;
        google.auth.GoogleAuth = origGoogleAuth;
        google.sheets = origSheets;
    }
});
