import express from "express";
import { trackEvent } from "../controller/eventController.js";

const eventRouter = express.Router();

eventRouter.post("/", trackEvent);

export default eventRouter;
