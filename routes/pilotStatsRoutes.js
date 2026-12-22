const express = require('express');
const reqAuth = require('../middleware/reqAuth');
const {
    getPilotStatsOverview,
    getIndividualPilotStats,
} = require('../controllers/pilotStatsController');

const router = express.Router();

// Protect all pilot statistics routes with existing JWT auth
router.use(reqAuth);

router.get('/overview', getPilotStatsOverview);
router.get('/pilot/:pilotName', getIndividualPilotStats);

module.exports = router;
