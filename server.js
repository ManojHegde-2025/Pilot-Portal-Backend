const express = require('express');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
dotenv.config();

const app = express()
const cors = require('cors');
app.use(cors()); // This allows Vercel to fetch your data

app.use(express.json());

const flightLogsRoutes = require('./routes/flightLogsRoutes');
const userRoutes = require('./routes/user')
const briefRoutes = require('./routes/briefRoutes')
const pilotStatsRoutes = require('./routes/pilotStatsRoutes')

app.use((req,res,next) => {
    console.log(req.path,req.method)
    next()
})

app.get('/',(req,res) => {
    res.json({msg: `Welcome to Pilot Portal`})
})

app.use('/api/flight-logs', flightLogsRoutes)
app.use('/api/user',userRoutes)
app.use('/api/brief',briefRoutes)
app.use('/api/pilot-stats', pilotStatsRoutes)

const PORT = process.env.PORT || 4000;

// connect to db
mongoose.connect(process.env.MONGO_URI)
.then(() => {
    // Listen for all Requests
app.listen(PORT,()=> {
    console.log(`Server is connected to database and successfully running on: http://localhost:${PORT} `)
})
})
