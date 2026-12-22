/**
 * Creates or updates the Quality department's prescription audit forms:
 *   1. "NCC MERP - Prescription Audit Checklist": drug grid, questions × drugs
 *   2. "Prescription Audit Checklist": OP patients, one prescription per submission, YES/NO per prescribing standard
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
// Every check is a question where YES = good and NO = issue. Never word one the other way round: analytics count YES as compliant.
// Both forms are used by the Quality team itself to audit other departments, so the form's own department
// may be assigned to them (allowOwnDepartment), unlike the cross-audit rule for other forms.
const FORMS = [
  {
    name: 'NCC MERP - Prescription Audit Checklist',
    ipidOptional: true, // IPID may be left blank; ward, unit and unit chief are still asked for
    description:
      'Prescription audit per NCC MERP categories. For each drug: YES = correct, NO = medication error.',
    defaultType: 'DRUG_MATRIX',
    sections: [
      {
        name: '1. PRESCRIPTION DETAILS',
        items: [
          { label: 'Total Number of Drugs', responseType: 'DRUG_COUNT' },
          { label: 'Age / Sex', responseType: 'AGE_SEX' },
          { label: 'Diagnosis', responseType: 'TEXT' },
          { label: 'DOP (Date of Prescription)', responseType: 'DATE' },
        ],
      },
      {
        name: '2. DOCTORS',
        items: [
          'Is the correct drug selected?',
          'Is the dose written and correct?',
          'Is the unit of measurement written and correct?',
          'Is the frequency written and correct?',
          'Is the route written and correct?',
          'Is the concentration written and correct?',
          'Is the rate of administration written and correct?',
          'Is the handwriting legible?',
          'Is it free of non-approved / error-prone abbreviations?',
          'Is the drug name written in capital letters?',
          'Is the generic name used?',
          'Is the drug dose modified where needed for drug-drug interaction?',
          'Is the drug / dose / administration modified where needed for food-drug interaction?',
        ],
      },
      {
        name: '3. DOCTORS / NURSES',
        items: [
          'Is the correct formulation transcribed / indented?',
          'Is the correct drug transcribed / indented?',
          'Is the correct strength transcribed / indented?',
        ],
      },
      {
        name: '4. PHARMACIST',
        items: [
          'Is the correct drug dispensed?',
          'Is the correct dose dispensed?',
          // TODO: item 19 was not visible in the source photos — replace with the wording from the paper form and re-run.
          'Item 19 (wording to be confirmed)',
          'Is the dispensed drug within expiry (not expired / near-expiry)?',
          'Is the labelling present and correct?',
          'Is the drug dispensed within the defined time?',
          'Is any generic / class substitution done only after consulting the prescribing doctor?',
        ],
      },
      {
        name: '5. NURSES',
        items: [
          'Is the drug given to the correct patient?',
          'Are all doses given (none omitted)?',
          'Is the correct dose given?',
          'Is the correct drug given?',
          'Is the correct formulation administered?',
          'Is the correct route of administration used?',
          'Is the drug given at the correct rate?',
          'Is the drug given for the correct duration?',
          'Is the drug given at the correct time? *',
          'Is the drug administration documented?',
          'Is the documentation by nursing staff complete and proper? **',
          'Is administration documented only for drugs actually given?',
        ],
      },
      {
        name: '6. REMARKS',
        items: [{ label: 'Remarks', responseType: 'TEXT' }],
      },
    ],
    expectedErrorRows: 35,
  },
  {
    // Paper register: one row per audited prescription. Patient name, UHID and audit date come from the form header.
    // For OP patients: no IPID, ward or unit. The Department dropdown is shown in the patient details at the top.
    name: 'Prescription Audit Checklist',
    patientType: 'OP',
    description: 'Audit of one prescription against prescribing standards. YES = standard met; every NO needs a remark.',
    defaultType: 'YES_NO',
    sections: [
      {
        name: '1. PRESCRIPTION DETAILS',
        items: [
          { label: 'Department', responseType: 'DEPARTMENT' },
          { label: 'Diagnosis', responseType: 'TEXT' },
        ],
      },
      {
        name: '2. PRESCRIBING STANDARDS',
        items: [
          { label: "Are the doctor's signature and Reg. No present?" },
          { label: 'Is the prescription written in generic names?' },
          { label: 'Is it written in capital letters and legible?' },
          { label: 'Is the drug allergy history / status documented?' },
          { label: 'Is it free of error-prone abbreviations?' },
          { label: 'Is the drug appropriate?' },
          { label: 'Is the dose appropriate?' },
          { label: 'Is the dose unit appropriate?' },
          { label: 'Is the frequency appropriate?' },
          { label: 'Is the route of administration (ROA) appropriate?' },
          { label: 'Is the duration appropriate?' },
          { label: 'Are directions / instructions given?' },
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
    form.patientType = spec.patientType || 'IP';
    form.allowOwnDepartment = true;
    form.ipidOptional = Boolean(spec.ipidOptional);
    form.isActive = true;
    await form.save();
    console.log(`ℹ️  Updated existing form "${spec.name}" (${form._id})`);
  } else {
    form = await FormTemplate.create({
      name: spec.name,
      description: spec.description,
      departments: [dept._id],
      isCommon: false,
      patientType: spec.patientType || 'IP',
      allowOwnDepartment: true,
      ipidOptional: Boolean(spec.ipidOptional),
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
