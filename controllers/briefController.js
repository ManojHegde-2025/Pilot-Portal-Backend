const mongoose = require('mongoose')
const Brief = require('../models/briefModel')

// Get all the Briefs
exports.getBrief = async (req, res) => {
    const user_id = req.user._id;
    const briefs = await Brief.find({user_id}).sort({createdAt: -1});
    if(!briefs){
        return res.status(400).json({error: 'No Briefs found'})
    }
    res.status(200).json(briefs)
}

// Get a Brief by its ID
exports.getBriefById = async(req,res) =>{
    const{id} = req.params;
    if(!mongoose.Types.ObjectId.isValid(id)){
        return res.status(400).json({error: 'Invalid Brief ID'})
    }
    const brief = await Brief.findById(id);
    if(!brief){
        return res.status(404).json({error: 'Brief not found'})
    }
    res.status(200).json(brief)
}

// Create a Brief
exports.createBrief = async (req,res) => {
    const user_id = req.user._id;
    const{
        pilot,
        flightNumber,
        description,
        members
    } = req.body;

    let emptyFields = [];
    if(!pilot){ emptyFields.push('pilot') }
    if(!flightNumber){ emptyFields.push('flightNumber') }
    if(!description){ emptyFields.push('description') }
    if(!members){ emptyFields.push('members') }

    if(emptyFields.length > 0) {
        return res.status(400).json({ error: 'Please fill in all required fields', emptyFields })
    }
    
    try{
        // save to mongodb
        const brief = await Brief.create({
            pilot, flightNumber, description, members,user_id
        });
        res.status(200).json(brief);
    }
    catch(error){
        res.status(400).json({error: error.message});
    }
    
}

// Delete a Brief by its ID
exports.deleteBrief = async (req,res) => {
    const {id} = req.params;
    if(!mongoose.Types.ObjectId.isValid(id)){
        return res.status(400).json({error: 'Invalid Brief ID'})
    }
    const brief= await Brief.findOneAndDelete({_id: id});
    if(!brief){
        return res.status(404).json({error: 'Brief not found'})
    }
    res.status(200).json({message: 'Brief deleted successfully'})
}

// Update a Brief by its ID
exports.updateBrief = async (req,res) => {
    const {id} = req.params;
    if(!mongoose.Types.ObjectId.isValid(id)){
        return res.status(400).json({error: 'Invalid Flight Log ID'})
    }
    const brief = await Brief.findByIdAndUpdate(id, req.body, {new: true});
    if(!brief){
        return res.status(404).json({error: 'Brief not found'})
    }
    res.status(200).json(brief)
}