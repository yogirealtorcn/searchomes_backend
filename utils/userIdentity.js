import userModel from "../models/Usermodel.js";
import UserAction from "../models/UserAction.js";

/** Empty shell = no real identity fields. */
export const isEmptyShell = (user) =>
  Boolean(user) && !user.email && !user.phone && !user.name;

export const findUserByBrowserId = async (browserId, select) => {
  if (!browserId) return null;
  const q = userModel.findOne({ browserId });
  if (select) q.select(select);
  return q;
};

/**
 * Set browserId only if the user has none yet.
 * Never overrides an existing browserId (email/phone/name match keeps original).
 * Clears empty shells that hold the same id.
 */
export const setBrowserIdIfEmpty = async (user, browserId) => {
  if (!user || !browserId) return user;
  if (user.browserId) return user; // already set — do not change

  const taken = await userModel.findOne({
    browserId,
    _id: { $ne: user._id },
  });

  if (taken) {
    if (isEmptyShell(taken)) {
      await userModel.deleteOne({ _id: taken._id });
    } else {
      // Another real user owns this device id — leave this user without it
      return user;
    }
  }

  user.browserId = browserId;
  return user;
};

/**
 * After we know userId, stamp it onto prior anonymous events for this device session.
 */
export const backfillEventsUserId = async (browserId, userId) => {
  if (!browserId || !userId) return;
  try {
    await UserAction.updateMany(
      { browserId, $or: [{ userId: null }, { userId: { $exists: false } }] },
      { $set: { userId } }
    );
  } catch (err) {
    console.error("backfillEventsUserId error:", err);
  }
};
