/**
 * Extra minimization for text that may leave the machine.
 * Roles, negations and transaction wording stay. Contacts, addresses,
 * links, signatures and listing identifiers do not.
 */

import { redactListingText } from "../classification/redactListingText.js";

export const JEV_FIELDS = [
  "PublicRemarks",
  "PrivateRemarks",
  "Inclusions",
  "Exclusions",
  "PossessionDetails",
  "MortgageComment",
  "ConditionOfSale",
];

const PLACEHOLDER = /^(?:null|undefined|n\/a|na|none|missing|-+|\[redacted\])$/i;

const SAFE_WORDS = new Set(`
  a an the and or of for to from with without within by on in at as is are was were be been being
  this that these those it its not no nor any all each every other another such only own
  new old large small great good full half one two three four five six upper lower main
  home house property room floor suite bedroom bathroom kitchen living dining family
  basement garage yard garden gardens backyard patio porch foyer entrance hall
  park lake bay river road street avenue drive court place way trail lane
  south north east west central royal old new
  sold selling sale seller sellers under over above below into onto per via
  power estate trustee trustees executor executors executrix bank banks lender
  mortgagee owner owners draft drafts purchaser buyer buyers tenant tenants
  possession probate will trust late deceased inheritance
  offer offers showing showings deposit certified cheque check payable
  included includes including except internet phone utilities water tank
  inspection report available upon request attached schedules schedule form
  listing brokerage agent representative designated binding contract
  university college school mall club community centre center campus
  public private professional corporation
  access acres address alarm algonquin allow already also amazing amenities appliances appointed
  area arm associated attach backsplash balcony bath bedrooms blackburn bloorcourt blue bluffs
  bonavista bonus bookcases bordering boy brampton branch breakfast brigt bring brown building
  built car carbon catholic causes cedar ceiling chandelier charge chef chest christie circular
  classic clients coffered coffred commons compressor concept confederation contemporary cottage
  countertop countryside course courts cove covered coverings coveted credit creek crown currently
  custom design detector development diligence disappointed display dollars dorion driveway due
  eastern easy efficency electric elegance enclave end engineering enjoy ensuites escape estates
  etobicoke exchange exemplary extensive extra extremely farm farms features fees fiesta filled
  finished finishes fireplace first floors flow frame freezer fridge frige front fully functional
  furnace furniture gas gazebo glass golf gourmet graceful grand granite grill grocery grounds gym
  hamlet hardward high hill homes hood hosp hot hrs huge imitation income incredible inground
  inside inspired interior interlock international interval irre irrigation island juliette just
  kennedy kit laundry lawn layout library lien lights like line listed location long lot luxuray
  maintenance mansion many marble master merges millwork monoxide month most moulding mount
  mountain multimillion must natural nestled never nitpicking oak ontario opportunity opulent
  ossington out outside oven panelled panels parking patios permit permits photos picky piece pits
  please pls points pool porches port pot premium prestigious prime primium principal quartz range
  rare rate ravine renovation rented resort revered ridges sandy sawmill scarborough sch security
  see semi shed shelves side sized skylight slats smoke soaking soaring solar solid sound spa
  spaces speakers splendid sprawling staged stained station stove structural style submission
  subway sunnybrook sunroom supplements surround swimming syst system tax throughout thru tier
  torontos tour transit trees true tub underground upgraded valley vast vendor vent village
  virtual virtually waiver walk wall window windows wine wood wooded woods yacht your
  light fixtures nature trails deal processing pomona tennis million puccini cozy office
  recreation steam sauna door openers circuit breaker hours notice thank you incldg
  chadeliers build brand potential rent curtain rods residence masterfully outstanding
  forested primary suites boasting scaled york glendon campus
`.split(/\s+/).filter(Boolean));

const REMOVALS = [
  [/\b(?:\d+,\s*)*(?:\d+\s*&\s*)?\d+\s+[\p{L}'-]+\s+(?:Island|Crescent|Arm|Line|Cottage)\b/gu, ""],
  [/\bWelcome to \d+-!/gi, "Welcome!"],
  [/\bSt\. [A-Z][a-z]+ [A-Z][a-z]+ Catholic School/g, "local school"],
  [/\bConv:\s*[A-Z]+#[A-Z0-9]*;?/gi, ""],
  [/\b[A-Z][a-z]+ [A-Z][a-z]+(?= shows on title)/g, "Owner"],
  [/\b(listing agent) [A-Z][a-z]+ [A-Z][a-z]+\b/g, "$1"],
  [/\b[A-Z][a-z]+ [A-Z][a-z]+ (?=Home Insp Report)/g, ""],
  [/\b[A-Z][a-z]+ [A-Z][a-z]+ (?=Community Recreation Centre)/g, ""],
  [/https?:\/\/\S+/gi, ""],
  [/\bwww\.\S+/gi, ""],
  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ""],
  [/(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]\d{4}/g, ""],
  [/\b[A-Z]\d{7,8}\b/g, ""],
  [/\b\d{7,}\b/g, ""],
  [/\b(?:[A-Z][A-Za-z.'-]{1,}\s+){1,5}(?:Street|Avenue|Ave|Road|Drive|Crescent|Court|Boulevard|Lane|Trail|Place|Way|Park|Gardens|Terrace|Highway|Parkway)\b(?:\s+(?:East|West|North|South))?/g, ""],
  [/\b(?:[Ss]igned|[Ss]ignature|[Rr]egards|[Ss]incerely)\b[:,]?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}/g, ""],
  [/\b(?:mr|mrs|ms|dr|prof)\.?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}\b/gi, ""],
  [/\bestate of the late\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}/gi, "estate of the late"],
  [/\b([Ee]state [Tt]rustees?|[Ee]xecutors?|[Ee]xecutrix(?:es)?|[Mm]ortgagees?)\s+[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})+/g, "$1"],
  [/\b(?:[A-Z][a-z]+\s+){1,3}Professional\s+Corporation\b/g, ""],
  [/\bwire\s+instructions?\b/gi, ""],
];

const LEFTOVER_PATTERNS = [
  ["email", /@/],
  ["url", /\b(?:https?:\/\/|www\.)/i],
  ["long-number", /\d{7,}/],
  ["postal-code", /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][ -]?\d[ABCEGHJ-NPRSTV-Z]\d\b/i],
  ["listing-key", /\b[A-Z]\d{7,8}\b/],
];

export function blankField(value) {
  if (value == null) return true;
  if (Array.isArray(value)) return value.length === 0;
  const text = String(value).trim();
  return text === "" || PLACEHOLDER.test(text);
}

export function fieldText(value) {
  if (blankField(value)) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (!Array.isArray(value)) return "";
  return value
    .filter((item) => item != null && typeof item !== "object")
    .map((item) => String(item))
    .join(". ");
}

export function minimizeText(value) {
  const original = fieldText(value);
  if (!original.trim()) return { text: "", flags: [] };
  let text = redactListingText(original).text;
  for (const [pattern, replacement] of REMOVALS) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, replacement);
  }
  text = text.replace(/\s{2,}/g, " ").trim();
  if (PLACEHOLDER.test(text)) text = "";
  return { text, flags: leftoverFlags(text) };
}

function leftoverFlags(text) {
  if (!text) return [];
  const flags = LEFTOVER_PATTERNS.filter(([, pattern]) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  }).map(([name]) => name);
  const pairs = text.match(/\b[A-Z][a-z]{2,}\s+[A-Z][a-z]{2,}\b/g) || [];
  if (pairs.some((pair) => pair.split(/\s+/).every((word) => !SAFE_WORDS.has(word.toLowerCase())))) {
    flags.push("possible-name");
  }
  return flags;
}

export function buildJevState(fields) {
  const state = {};
  for (const name of Object.keys(fields || {})) {
    if (!JEV_FIELDS.includes(name)) {
      throw new Error(`Jev input contains a field outside the seven-field allowlist: ${name}`);
    }
  }
  for (const name of JEV_FIELDS) {
    const text = typeof fields?.[name] === "string" ? fields[name].trim() : "";
    if (!text || PLACEHOLDER.test(text)) continue;
    if (/^'[=+\-@\t\r]/.test(text)) {
      throw new Error("Formula-escaped CSV text cannot be model input.");
    }
    state[name] = text;
  }
  if (!Object.keys(state).length) {
    throw new Error("Jev input is empty after minimization.");
  }
  return state;
}

export default { JEV_FIELDS, blankField, fieldText, minimizeText, buildJevState };
