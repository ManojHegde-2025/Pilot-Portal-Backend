const path = require('path');
const { google } = require('googleapis');
const FlightLogs = require('../models/flightLogsModel');
const mongoose = require('mongoose');
const { buildFlightLogsQuery } = require('../utils/flightLogFilter');
const { updateSingleCellTotal } = require('../utils/sheetTotals');


// Get all flight logs (with optional status, date range, and voltage range filters)

exports.getFlightLogs = async (req, res) => {
    const user_id = req.user._id;
    const { filter, error } = buildFlightLogsQuery(user_id, req.query || {});

    if (error) {
        return res.status(400).json({ error });
    }

    try {
        const flightLogs = await FlightLogs.find(filter).sort({ createdAt: -1 });
        res.status(200).json(flightLogs);
    } catch (err) {
        res.status(500).json({ error: err.message || 'Failed to fetch flight logs' });
    }
}

// Get a Flight Log by its ID
exports.getFlightLogById = async(req,res) =>{
    const{id} = req.params;
    if(!mongoose.Types.ObjectId.isValid(id)){
        return res.status(400).json({error: 'Invalid Flight Log ID'})
    }
    const flightLog = await FlightLogs.findById(id);
    if(!flightLog){
        return res.status(404).json({error: 'Flight Log not found'})
    }
    res.status(200).json(flightLog)
}

// create a new Flight Log

// exports.createFlightLog = async (req,res) => {
//     const {pilot,coPilot,min,sec,batteryNumber,takeOffVoltage,landingVoltage,wind,windDirection,description} = req.body;

//     // add empty fields during frontend

//     let emptyFields = [];
//     if(!pilot){
//         emptyFields.push('pilot')
//     }
//     else if(!coPilot){
//         emptyFields.push('coPilot')
//     }
//     else if(!min){
//         emptyFields.push('min')
//     }
//     else if(!sec){
//         emptyFields.push('sec')
//     }
//     else if(!batteryNumber){
//         emptyFields.push('batteryNumber')
//     }
//     else if(!takeOffVoltage){
//         emptyFields.push('takeOffVoltage')
//     }
//     else if(!landingVoltage){
//         emptyFields.push('landingVoltage')
//     }
//     else if(!wind){
//         emptyFields.push('wind')
//     }
//     else if(!windDirection){
//         emptyFields.push('windDirection')
//     }
//     else if(!description){
//         emptyFields.push('description')
//     }

//     try{
//         const flightLog = await FlightLogs.create({
//             pilot,
//             coPilot,
//             min,
//             sec,
//             batteryNumber,
//             takeOffVoltage,
//             landingVoltage,
//             wind,
//             windDirection,
//             description
//         })
//         res.status(200).json(flightLog)
//     }catch(error){
//         res.status(400).json({error: error.message})
//     }
// }

exports.createFlightLog = async (req,res) => {
    const user_id = req.user._id;
    
    const {
        aircraftCategory, 
        pilot, 
        flightNumber, 
        flightStatus,
        coPilot, 
        min, 
        sec, 
        batteryNumber, // This will be used as the tab name for the Battery Sheet
        takeOffVoltage, 
        landingVoltage, 
        wind,      // This is now a Number
        windUnit,
        windDirection, 
        description
    } = req.body;

    let emptyFields = [];
    if(!aircraftCategory){ emptyFields.push('aircraftCategory') }
    if(!pilot){ emptyFields.push('pilot') }
    if(!flightNumber){ emptyFields.push('flightNumber') }
    if(!flightStatus){ emptyFields.push('flightStatus') }
    if(!coPilot){ emptyFields.push('coPilot') }
    if(!min){ emptyFields.push('min') }
    if(!sec){ emptyFields.push('sec') }
    if(!batteryNumber){ emptyFields.push('batteryNumber') }
    if(!takeOffVoltage){ emptyFields.push('takeOffVoltage') }
    if(!landingVoltage){ emptyFields.push('landingVoltage') }
    // Wind is 0 if it's calm, so we only check if it's undefined or null
    if(wind === undefined || wind === null){ emptyFields.push('wind') }
    if(!windUnit){ emptyFields.push('windUnit') }
    if(!windDirection){ emptyFields.push('windDirection') }

    if(emptyFields.length > 0) {
        return res.status(400).json({ error: 'Please fill in all required fields', emptyFields })
    }

    try {
        // 1. Save to MongoDB
        const flightLog = await FlightLogs.create({
            aircraftCategory, pilot, flightNumber, flightStatus, coPilot, min, sec, batteryNumber, takeOffVoltage, landingVoltage, wind, windUnit, windDirection, description, user_id
        });

        // 2. Google Sheets Authentication
        const auth = new google.auth.GoogleAuth({
            keyFile: path.join(__dirname, '..', 'google-credentials.json'), 
            scopes: ['https://www.googleapis.com/auth/spreadsheets'],
        });
        const sheets = google.sheets({ version: 'v4', auth });

        // 3. Convert flight time to a fraction of a day (Google Sheets Time Standard)
        const flightSeconds = (Number(min) * 60) + Number(sec);
        const timeFraction = flightSeconds / 86400; // 86400 seconds in a day

        const pilotSpreadsheetId = '1qEaQt4Eb45ttjt-qjLUCj6Xg1nFlks_CdQpIWj8qlao';
        const batterySpreadsheetId = '1SyibGy6hlygv_m3Vud_QabzQb-LjALQu0O4sRMEBBnY';

        // --- SHEET 1: PILOT PORTAL ---
        const isFixedWing = aircraftCategory === 'Fixed-Wing';
        const pilotTotalCol = isFixedWing ? 'D' : 'I';
        const pilotRange = isFixedWing ? `${pilot}!A:C` : `${pilot}!F:H`;

        const pilotRow = [
            new Date().toLocaleDateString('en-GB'),
            `${min}m ${sec}s`,
            description,
        ];

        await sheets.spreadsheets.values.append({
            spreadsheetId: pilotSpreadsheetId,
            range: pilotRange,
            valueInputOption: 'USER_ENTERED',
            resource: { values: [pilotRow] },
        });

        await updateSingleCellTotal(sheets, {
            spreadsheetId: pilotSpreadsheetId,
            sheetName: pilot,
            col: pilotTotalCol,
            startRow: 4,
            timeFraction,
        });

        // --- SHEET 2: BATTERY CYCLE ---
        const cyclesFormula = `=N(INDIRECT("G"&(ROW()-1))) + 1`;

        const batteryRow = [
            new Date().toLocaleDateString('en-GB'), // A: DATE
            pilot,                                 // B: PILOT
            coPilot,                               // C: CO-PILOT
            takeOffVoltage,                        // D: TAKEOFF VOLTAGE
            landingVoltage,                        // E: LANDING VOLTAGE
            `${min}m ${sec}s`,                     // F: DURATION
            cyclesFormula,                         // G: CYCLES
        ];

        await sheets.spreadsheets.values.append({
            spreadsheetId: batterySpreadsheetId,
            range: `${batteryNumber}!A:G`,
            valueInputOption: 'USER_ENTERED',
            resource: { values: [batteryRow] },
        });

        await updateSingleCellTotal(sheets, {
            spreadsheetId: batterySpreadsheetId,
            sheetName: batteryNumber,
            col: 'H',
            startRow: 2,
            timeFraction,
        });

        res.status(200).json(flightLog);
        
    } catch(error) {
        res.status(400).json({error: error.message});
    }
}

// Delete a Flight Log by ID

exports.deleteFlightLog = async (req,res) => {
    const {id} = req.params;
    if(!mongoose.Types.ObjectId.isValid(id)){
        return res.status(400).json({error: 'Invalid Flight Log ID'})
    }
    const flightLog = await FlightLogs.findOneAndDelete({_id: id});
    if(!flightLog){
        return res.status(404).json({error: 'Flight Log not found'})
    }
    res.status(200).json({message: 'Flight Log deleted successfully'})
}

// Update a Flight Log by its ID

exports.updateFlightLog = async (req,res) => {
    const {id} = req.params;
    if(!mongoose.Types.ObjectId.isValid(id)){
        return res.status(400).json({error: 'Invalid Flight Log ID'})
    }
    const flightLog = await FlightLogs.findByIdAndUpdate(id, req.body, {new: true});
    if(!flightLog){
        return res.status(404).json({error: 'Flight Log not found'})
    }
    res.status(200).json(flightLog)
}
