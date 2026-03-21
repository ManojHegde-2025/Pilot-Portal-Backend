const mongoose = require('mongoose')
const Schema = mongoose.Schema

const briefschema = new Schema({
    pilot:{
        type:String,
        required:true
    }, 
    flightNumber:{
        type:Number,
        required:true
    },
    description:{
        type:String,
        required:true
    },
    members:{
        type:String,
        required:true
    },
    user_id: {          
        type: String,
        required: true
    },
}, {timestamps: true});

module.exports = mongoose.model('Brief', briefschema );