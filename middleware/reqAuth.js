const jwt = require('jsonwebtoken')
const User = require('../models/userModel')

const reqAuth = async (req,res,next ) => {
    // verify authentication
    const {authorization} = req.headers

    if(!authorization){
        return res.status(401).json({error:"Authentication token required"})
    }

    // bearer hjslkjkl.hgjkslncmjhd.jksggcbnxhgs

    const token = authorization.split(' ')[1]

    try{
        const decoded = jwt.verify(token,process.env.SECRET)
        req.user = await User.findOne({_id: decoded._id}).select('_id tokenVersion');

        if(!req.user){
            return res.status(401).json({error: "request is not authorized"})
        }

        const currentVersion = req.user.tokenVersion || 0;
        const tokenValid = typeof decoded.tv === 'number'
            ? decoded.tv === currentVersion
            : currentVersion === 0;

        if(!tokenValid){
            return res.status(401).json({error: "request is not authorized"})
        }

        next();
    }
    catch(error){
        res.status(401).json({error: "request is not authorized"})
    }
}

module.exports  = reqAuth