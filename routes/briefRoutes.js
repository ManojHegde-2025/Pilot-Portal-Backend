const express = require('express');
const {
    getBrief,
    getBriefById,
    createBrief,
    deleteBrief,
    updateBrief
} = require('../controllers/briefController');
const reqAuth = require('../middleware/reqAuth')
const router = express.Router();

// authentication for all routes
router.use(reqAuth)
/**
 * Route: /api/flight-logs
 * Method: GET
 * Description: Get all flight logs
 * Access: Public
 * Parameters: None
 */
router.get('/',getBrief)

/**
 * Route: /api/flight-logs/:id
 * Method: GET
 * Description: Get a single flight log by its ID
 * Access: Public
 * Parameters: id
 */
router.get('/:id', getBriefById)

/**
 * Route: /api/flight-logs/
 * Method: POST
 * Description: Create a new flight log
 * Access: Public
 * Parameters: None
 */
router.post('/', createBrief)

/**
 * Route: /api/flight-logs/:id
 * Method: DELETE
 * Description: Delete a flight log by its ID
 * Access: Public
 * Parameters: id
 */
router.delete('/:id', deleteBrief)

/**
 * Route: /api/flight-logs/:id
 * Method: PATCH
 * Description: Update a flight log by its ID
 * Access: Public
 * Parameters: id
 */
router.patch('/:id', updateBrief)

module.exports = router;