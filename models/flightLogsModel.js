const mongoose = require('mongoose');

const Schema = mongoose.Schema;

const flightLogsSchema = new Schema({
    // New field for Flight Number
    flightNumber: {
        type: Number,
        required: true
    },
    // New field for Flight Status with the specific emojis
    flightStatus: {
        type: String,
        required: true,
        enum: [
            'Safe flight \u2705',
            'Flight with damage(reparable) \u274E',
            'Safe landing but Prop broke \u2714\uFE0F',
            'fuselage or wing with prop broke \uD83D\uDEAB',
            'avionics damage \u203C\uFE0F',
            'Crash \u274C'
        ]
    },
    pilot: {
        type: String,
        required: true
    },
    coPilot: {
        type: String,
        required: true
    },
    min: {
        type: Number,
        required: true
    },
    sec: {
        type: Number,
        required: true
    },
    batteryNumber: {
        type: String,
        required: true
    },
    takeOffVoltage: {
        type: Number,
        required: true
    },
    landingVoltage: {
        type: Number,
        required: true
    },
    wind: {
        type: Number,
        required: true
    },
    // Added windUnit so the number makes sense in the database
    windUnit: {
        type: String,
        required: true,
        default: 'm/s'
    },
    windDirection: {
        type: String,
        required: true
    },
    description: {
        type: String,
        required: true
    },
    user_id: {          
        type: String,
        required: true
    },
    aircraftCategory: {
        type: String,
        required: true,
        enum: ['Fixed-Wing', 'Multirotor'],
        default: 'Fixed-Wing' 
    }
}, {timestamps: true});

flightLogsSchema.index({ flightStatus: 1, createdAt: -1 });

module.exports = mongoose.model('FlightLogs', flightLogsSchema);