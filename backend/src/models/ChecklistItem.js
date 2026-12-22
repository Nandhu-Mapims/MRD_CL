const mongoose = require('mongoose');

const RESPONSE_TYPES = ['YES_NO', 'MULTI_SELECT', 'TEXT', 'DRUG_COUNT', 'DRUG_MATRIX', 'DEPARTMENT', 'AGE_SEX', 'DATE'];
// Most drugs one NCC MERP prescription audit can hold (the paper sheet has 10; keep in sync with Form.jsx)
const MAX_DRUGS = 50;

const checklistItemSchema = new mongoose.Schema(
  {
    label: { type: String, required: true, trim: true },
    // single department or "ALL" (common item)
    departmentScope: {
      type: String,
      enum: ['SINGLE', 'ALL'],
      default: 'SINGLE',
      required: true,
    },
    department: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      required: function () {
        return this.departmentScope === 'SINGLE';
      },
    },
    formTemplate: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FormTemplate',
      required: false,
    },
    // Section name within the form (e.g., "ADMISSION SLIP", "CONSENT", "OT")
    section: { type: String, trim: true },
    // Response type for the checklist item.
    // DRUG_COUNT: number of drugs on the prescription (1–MAX_DRUGS); sets the column count of DRUG_MATRIX rows in the same form.
    // DRUG_MATRIX: a question answered per drug; stored as YES (good for every drug) / NO (issue in any) plus affectedDrugs (the NO drugs).
    // DEPARTMENT: dropdown of hospital departments, stored as the department name.
    // AGE_SEX: age + unit + sex, stored like "45 YEARS / MALE". DATE: date picker, stored as DD-MM-YYYY.
    responseType: {
      type: String,
      enum: RESPONSE_TYPES,
      default: 'YES_NO',
    },
    // Options for DROPDOWN type (comma-separated or array)
    responseOptions: { type: String, trim: true }, // e.g., "Option1,Option2,Option3"
    isActive: { type: Boolean, default: true },
    order: { type: Number, default: 0 },
    isMandatory: { type: Boolean, default: false },
  },
  { timestamps: true }
);

const ChecklistItem = mongoose.model('ChecklistItem', checklistItemSchema);
ChecklistItem.RESPONSE_TYPES = RESPONSE_TYPES;
ChecklistItem.MAX_DRUGS = MAX_DRUGS;

module.exports = ChecklistItem;


