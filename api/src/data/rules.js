const CBSE = "CBSE";
// To add a board: put its name here and its starting rules in FIRST_RULES.
const BOARDS = [CBSE];
const STATES = ["Andaman and Nicobar Islands", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chandigarh", "Chhattisgarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand", "Karnataka", "Kerala", "Ladakh", "Lakshadweep", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Puducherry", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal"];
const CLASSES = ["Nursery", "LKG", "UKG", ...Array.from({ length: 12 }, (_, i) => `Class ${i + 1}`)];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// When a document is needed.
const WHEN = {
  ALWAYS: "every student",
  PREVIOUS_SCHOOL: "a student who attended another school",
  OTHER_BOARD: "a student from another board",
  TRANSFER_ONLY: "a student from another board, in a class with no direct admission",
  ABROAD: "a student from a school abroad",
};
const LATE = { PERMISSION: "Only with the board's permission", NOT_ALLOWED: "Not allowed" };

const PAGE = "https://www.cbse.gov.in/cbsenew/admission.html";
const START = "2026-12-31T00:00:00+05:30";

// Version 1. `checked` means the value was compared with the official source.
const FIRST_RULES = [
  {
    scope: CBSE, reason: "Starting rules, from CBSE's admission page",
    rules: {
      lastDay: 31, lastMonth: 8, lastDateFrom: 9, late: "PERMISSION",
      passFrom: 9, recognisedOnly: true,
      noDirect: [10, 12], approvalDays: 30,
      sectionLimit: 40, sectionMax: 45, sectionMaxFor: "A student who joins mid-session because of a parent's transfer, or who must repeat the class",
      documents: [
        { name: "Birth certificate", when: "ALWAYS", from: 1, to: 12 },
        { name: "Transfer certificate from the last school", when: "PREVIOUS_SCHOOL", from: 2, to: 12 },
        { name: "Mark sheet or proof of passing the last class", when: "PREVIOUS_SCHOOL", from: 2, to: 12 },
        { name: "Transfer certificate countersigned by the other board's education authority", when: "OTHER_BOARD", from: 2, to: 12 },
        { name: "Proof of the parents' transfer or the family's move", when: "TRANSFER_ONLY", from: 9, to: 12 },
        { name: "Eligibility certificate from CBSE", when: "ABROAD", from: 1, to: 12 },
      ],
      notes: "A student who is expelled, rusticated or barred from exams by any board cannot be admitted.\nA student cannot join a higher class than the transfer certificate allows.\nA student keeps the same admission number for the whole time at the school, and gets it back after returning.",
      sources: [
        { covers: "Classes 9 to 12, last date and documents", url: PAGE, checked: true },
        { covers: "Students per section", url: "https://news.careers360.com/cbse-allows-up-to-45-students-per-section-in-case-of-mid-session-essential-repeat-category-school-admissions", checked: false },
        { covers: "Last date for Class 10 and 12 cases, circular of 28 August 2025", url: "https://www.staffnews.in/2025/08/strict-adherence-to-last-date-for-direct-admission.html", checked: false },
      ],
    },
  },
  {
    scope: "Delhi", reason: "Starting age limit, from a news report of the Delhi circular",
    rules: {
      cutDay: 31, cutMonth: 3, ages: [{ class: "Class 1", min: 6, max: 7 }], notes: "",
      sources: [{ covers: "Class 1 age from session 2026-27", url: "https://www.tribuneindia.com/news/delhi/govt-fixes-minimum-age-for-class-1-admission-at-6-yrs", checked: false }],
    },
  },
].map((r) => ({ ...r, version: 1, effectiveFrom: new Date(START), changedBy: "System" }));

module.exports = { BOARDS, STATES, CLASSES, MONTHS, WHEN, LATE, FIRST_RULES };
