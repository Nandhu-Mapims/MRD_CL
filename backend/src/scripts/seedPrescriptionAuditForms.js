/**
 * Creates or updates the Quality department's prescription audit forms:
 *   1. "NCC MERP - Prescription Audit Checklist": drug grid, error types × Drug 1–10
 *   2. "Prescription Audit Checklist": one prescription per submission, YES/NO per prescribing standard
 *
 * Safe to re-run: each form is matched by name + department, and each item by form + section + order,
 * so relabelling an item here and re-running updates it in place (existing submissions keep pointing at it).
 * Edit these forms here rather than in the admin form builder, which deletes and recreates every item on save.
 *
 * Usage:  npm run seed:prescription-audits                 (department code QUALITY)
 *         npm run seed:prescription-audits -- --dept=QA     (another department code)
 * In the production container:
 *         docker exec mrd-backend node src/scripts/seedPrescriptionAuditForms.js
 *
 * Writes to whatever database MONGO_URI points at.
 */
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const Department = require('../models/Department');
const FormTemplate = require('../models/FormTemplate');
const ChecklistItem = require('../models/ChecklistItem');

// Section names are numbered because the audit form lists sections alphabetically.
// An item given as a plain string uses the form's defaultType.
const FORMS = [
  {
    name: 'NCC MERP - Prescription Audit Checklist',
    description:
      'Prescription audit per NCC MERP categories. Tick each drug (Drug 1–10) in which an error type was found; ' +
      'rows with no drug ticked are recorded as no error.',
    defaultType: 'DRUG_MATRIX',
    sections: [
      {
        name: '1. PRESCRIPTION DETAILS',
        items: [
          { label: 'Total Number of Drugs', responseType: 'DRUG_COUNT', isMandatory: true },
          { label: 'Age / Sex', responseType: 'TEXT' },
          { label: 'Diagnosis', responseType: 'TEXT' },
          { label: 'DOP (Date of Prescription)', responseType: 'TEXT' },
        ],
      },
      {
        name: '2. DOCTORS',
        items: [
          'Incorrect Drug selection',
          'No / Wrong Dose',
          'No / Wrong Unit of measurements',
          'No / Wrong Frequency',
          'No / Wrong Route',
          'No / Wrong Concentration',
          'No / Wrong Rate of administration',
          'Illegible hand writing',
          'Non-Approved / Error Prone Abbreviations Used',
          'Non-Usage of Capital Letters for drug Names',
          'Non-Usage of Generic Names',
          'Non-Modification of drug dose keeping in mind drug-drug interaction',
          'Non-Modification of drug administration/dose/drug keeping in mind food-drug interaction',
        ],
      },
      {
        name: '3. DOCTORS / NURSES',
        items: [
          'Wrong formulation Transcribed / Indented',
          'Wrong Drug Transcribed / Indented',
          'Wrong Strength Transcribed / Indented',
        ],
      },
      {
        name: '4. PHARMACIST',
        items: [
          'Wrong Drug Dispensed',
          'Wrong Dose Dispensed',
          // TODO: item 19 was not visible in the source photos — replace with the wording from the paper form and re-run.
          'Item 19 (wording to be confirmed)',
          'Expired / Near-expiry Drugs Dispensed',
          'No / Wrong Labelling',
          'Delay in Dispense > Defined Time',
          'Generic or Class substitute done without consultation with the Prescribing Doctor',
        ],
      },
      {
        name: '5. NURSES',
        items: [
          'Wrong Patient',
          'Dose Omission',
          'Improper Dose',
          'Wrong Drug',
          'Wrong Formulation Administered',
          'Wrong Route of Administration',
          'Wrong Rate',
          'Wrong Duration',
          'Wrong Time *',
          'No Documentation of Drug Administration',
          'Incomplete / Improper Documentation By Nursing Staff **',
          'Documentation without Administration',
        ],
      },
    ],
    expectedErrorRows: 35,
  },
  {
    // Paper register: one row per audited prescription. Patient name, UHID and audit date come from the form header.
    // Checks are worded so that YES = compliant, which is what analytics count.
    name: 'Prescription Audit Checklist',
    description: 'Audit of one prescription against prescribing standards. YES = standard met; every NO needs a remark.',
    defaultType: 'YES_NO',
    sections: [
      {
        name: '1. PRESCRIPTION DETAILS',
        items: [
          { label: 'Department (prescribing)', responseType: 'TEXT', isMandatory: true },
          { label: 'Diagnosis', responseType: 'TEXT' },
        ],
      },
      {
        name: '2. PRESCRIBING STANDARDS',
        items: [
          { label: "Doctor's signature and Reg. No present", isMandatory: true },
          { label: 'Prescribed in generic names', isMandatory: true },
          { label: 'Written in capital letters / legible', isMandatory: true },
          { label: 'Drug allergy history / status documented', isMandatory: true },
          { label: 'No error-prone abbreviations used', isMandatory: true },
          { label: 'Appropriate drug', isMandatory: true },
          { label: 'Appropriate dose', isMandatory: true },
          { label: 'Appropriate dose unit', isMandatory: true },
          { label: 'Appropriate frequency', isMandatory: true },
          { label: 'Appropriate route of administration (ROA)', isMandatory: true },
          { label: 'Appropriate duration', isMandatory: true },
          { label: 'Directions / instructions given', isMandatory: true },
        ],
      },
      {
        name: '3. REMARKS',
        items: [{ label: 'Remarks', responseType: 'TEXT' }],
      },
    ],
  },
];

function parseDeptCode() {
  const arg = process.argv.find((a) => a.startsWith('--dept='));
  return (arg ? arg.slice('--dept='.length) : 'QUALITY').trim().toUpperCase();
}

async function upsertForm(spec, dept) {
  const sections = spec.sections.map((s, idx) => ({ name: s.name, order: idx }));
  let form = await FormTemplate.findOne({ name: spec.name, departments: dept._id });
  if (form) {
    form.description = spec.description;
    form.sections = sections;
    form.isActive = true;
    await form.save();
    console.log(`ℹ️  Updated existing form "${spec.name}" (${form._id})`);
  } else {
    form = await FormTemplate.create({
      name: spec.name,
      description: spec.description,
      departments: [dept._id],
      isCommon: false,
      sections,
      isActive: true,
    });
    console.log(`✅ Created form "${spec.name}" (${form._id})`);
  }

  let created = 0;
  let updated = 0;
  let gridNo = 0; // continuous numbering of drug-grid rows across sections, matching the paper form
  for (const section of spec.sections) {
    for (const [idx, raw] of section.items.entries()) {
      const def = typeof raw === 'string' ? { label: raw } : raw;
      const responseType = def.responseType || spec.defaultType;
      const order = responseType === 'DRUG_MATRIX' ? ++gridNo : idx + 1;
      const filter = { formTemplate: form._id, section: section.name, order };
      const fields = {
        label: def.label,
        responseType,
        isMandatory: Boolean(def.isMandatory),
        departmentScope: 'SINGLE',
        department: dept._id,
        isActive: true,
      };
      const existing = await ChecklistItem.findOne(filter);
      if (existing) {
        existing.set(fields);
        await existing.save();
        updated++;
      } else {
        await ChecklistItem.create({ ...filter, ...fields });
        created++;
      }
    }
  }

  console.log(`   Checklist items: ${created} created, ${updated} updated`);
  if (spec.expectedErrorRows && gridNo !== spec.expectedErrorRows) {
    console.warn(`⚠️  Expected ${spec.expectedErrorRows} drug-grid rows, seeded ${gridNo}`);
  }
}

async function run() {
  const deptCode = parseDeptCode();
  await connectDB();

  const dept = await Department.findOne({ code: deptCode });
  if (!dept) {
    const all = await Department.find({}, 'name code').sort({ code: 1 }).lean();
    console.error(`❌ No department with code "${deptCode}". Existing codes: ${all.map((d) => d.code).join(', ') || '(none)'}`);
    console.error('   Re-run with --dept=<CODE>, or create the department in Admin → Departments first.');
    process.exitCode = 1;
    return;
  }

  console.log(`Department: ${dept.name} (${dept.code})`);
  for (const spec of FORMS) {
    await upsertForm(spec, dept);
  }
}

run()
  .catch((err) => {
    console.error('❌ Seeding failed:', err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
