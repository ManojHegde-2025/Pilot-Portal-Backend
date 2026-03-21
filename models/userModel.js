const mongoose = require('mongoose');

// import bcrypt for password hashing
const bcrypt = require('bcrypt')
const Validator = require('validator')
const Schema = mongoose.Schema;

const userSchema = new Schema({
    name: {
        type: String,
        required: true, // Now everyone must provide a name
    },
    email:{
        type: String,
        required: true,
        unique: true,
    },
    password:{
        type: String,
        required: true,
    }

})

// static signup method note : can't use arrow function here bcz we r using 'this'

userSchema.statics.signup = async function (name,email,password){
    const exists = await this.findOne({email})

    if(!name || !email || !password){
        throw Error('All fields are mandatory')
    }
    if(!Validator.isEmail(email)){
       throw Error('Enter a valid email address') 
    }
    if(!Validator.isStrongPassword(password)){
        throw Error('Enter a STRONG Password !!!')
    }

    if (exists){
        throw Error('Email already Exists')
    }

    const salt = await bcrypt.genSalt(8);
    const hash = await bcrypt.hash(password, salt); // if we are not using salt then no need to add salt in this line

    const user = await this.create({ name, email, password: hash });
    return user;
}

// static login method 
userSchema.statics.login = async function (email,password){
    const exists = await this.findOne({email})

    if(!email || !password){
        throw Error('All fields are mandatory')
    }

    const user = await this.findOne({email})
    if(!user){
        throw Error("incorrect email !!!")
    }

    const match = await bcrypt.compare(password, user.password)
    if(!match){
        throw Error("incorrect password !!!")
    }
    return user;
}
module.exports = mongoose.model('User', userSchema)