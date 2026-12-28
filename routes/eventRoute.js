import express from "express";
import { searchActivity, trackEvent } from "../controller/eventController.js";

const eventRouter = express.Router();

eventRouter.post("/", trackEvent);
eventRouter.get("/search-activity", searchActivity);

export default eventRouter;
