import express from "express";
import {
  progressiveSignup,
  resolveByBrowser,
  getMe,
  adminlogin,
} from "../controller/Usercontroller.js";

const userrouter = express.Router();

userrouter.post("/progressive", progressiveSignup);
userrouter.post("/resolve", resolveByBrowser);
userrouter.get("/me", getMe);
userrouter.post("/admin", adminlogin);

export default userrouter;
