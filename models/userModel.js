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
    },
    tokenVersion: {
        type: Number,
        default: 0,
    }

})

userSchema.statics.validatePasswordStrength = function (password) {
    if (!password || !Validator.isStrongPassword(password)) {
        throw Error('Enter a STRONG Password !!!');
    }
};

userSchema.statics.hashPassword = async function (password) {
    const salt = await bcrypt.genSalt(8);
    return bcrypt.hash(password, salt);
};

// static signup method note : can't use arrow function here bcz we r using 'this'

userSchema.statics.signup = async function (name,email,password){
    const exists = await this.findOne({email})

    if(!name || !email || !password){
        throw Error('All fields are mandatory')
    }
    if(!Validator.isEmail(email)){
       throw Error('Enter a valid email address') 
    }
    this.validatePasswordStrength(password)

    if (exists){
        throw Error('Email already Exists')
    }

    const hash = await this.hashPassword(password);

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