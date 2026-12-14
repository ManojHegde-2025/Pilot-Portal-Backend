/**
 * Parses a Google Sheets cell value (from UNFORMATTED_VALUE) into a day fraction.
 * Supports numeric serial fractions, numeric strings, and HH:MM:SS / MM:SS strings.
 *
 * @param {unknown} value
 * @returns {number}
 */
function parseSheetTimeFraction(value) {
    if (value === null || value === undefined || value === '') {
        return 0;
    }

    if (typeof value === 'number') {
        return Number.isFinite(value) && value > 0 ? value : 0;
    }

    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
            return 0;
        }

        if (trimmed.includes(':')) {
            const parts = trimmed.split(':').map(Number);
            if (parts.every((part) => Number.isFinite(part) && part >= 0)) {
                if (parts.length === 3) {
                    const [hours, minutes, seconds] = parts;
                    return (hours * 3600 + minutes * 60 + seconds) / 86400;
                }
                if (parts.length === 2) {
                    const [minutes, seconds] = parts;
                    return (minutes * 60 + seconds) / 86400;
                }
            }
            return 0;
        }

        const parsed = Number(trimmed);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }

    return 0;
}

/**
 * Formats a day fraction as a zero-padded HH:MM:SS duration string so Google Sheets
 * (with USER_ENTERED) parses it as a Duration rather than displaying a raw decimal.
 *
 * @param {number} dayFraction
 * @returns {string}
 */
function formatDurationString(dayFraction) {
    const totalSeconds = Math.max(0, Math.round(dayFraction * 86400));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Reads the current cumulative total from a sheet's total column (migrating from the
 * last non-empty row if legacy per-row totals exist), adds `timeFraction`, writes the
 * updated total into the single target cell (`${col}${startRow}`), and clears any legacy
 * total cells below `startRow`.
 *
 * @param {import('googleapis').sheets_v4.Sheets} sheets
 * @param {{
 *   spreadsheetId: string,
 *   sheetName: string,
 *   col: string,
 *   startRow: number,
 *   timeFraction: number,
 * }} options
 * @returns {Promise<number>} The updated total day fraction written to the cell.
 */
async function updateSingleCellTotal(sheets, { spreadsheetId, sheetName, col, startRow, timeFraction }) {
    const columnRange = `${sheetName}!${col}${startRow}:${col}`;
    const getRes = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: columnRange,
        valueRenderOption: 'UNFORMATTED_VALUE',
    });

    const rows = (getRes && getRes.data && getRes.data.values) || [];
    let currentTotal = 0;

    for (let i = rows.length - 1; i >= 0; i -= 1) {
        const cell = rows[i] && rows[i][0];
        if (cell !== undefined && cell !== null && cell !== '') {
            currentTotal = parseSheetTimeFraction(cell);
            break;
        }
    }

    const updatedTotal = currentTotal + timeFraction;
    const formattedTotal = formatDurationString(updatedTotal);
    const targetCell = `${sheetName}!${col}${startRow}`;

    await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: targetCell,
        valueInputOption: 'USER_ENTERED',
        resource: { values: [[formattedTotal]] },
    });

    if (rows.length > 1) {
        await sheets.spreadsheets.values.clear({
            spreadsheetId,
            range: `${sheetName}!${col}${startRow + 1}:${col}`,
        });
    }

    return updatedTotal;
}

module.exports = {
    parseSheetTimeFraction,
    formatDurationString,
    updateSingleCellTotal,
};
