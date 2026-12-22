const mongoose = require('mongoose');

const formTemplateSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String },
    departments: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Department',
      },
    ],
    // Flag to indicate this form is common (e.g. ANAE, NUS) for all departments
    isCommon: { type: Boolean, default: false },
    // Assigned users (doctors) who can access this form
    // If empty, all users in the department can access
    assignedUsers: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    // Sections within the form (e.g., "ADMISSION SLIP", "CONSENT", "OT", etc.)
    sections: [
      {
        name: { type: String, required: true, trim: true },
        order: { type: Number, default: 0 },
        description: { type: String },
      },
    ],
    // OP forms have no IPID, ward or unit: the auditor picks a department (DEPARTMENT item) and the server creates a visit ID
    patientType: { type: String, enum: ['IP', 'OP'], default: 'IP' },
    // Normally only users from OTHER departments may be assigned (cross audit). When true, the form's own
    // department may be assigned too: e.g. Quality's forms, which the Quality team uses to audit other departments.
    allowOwnDepartment: { type: Boolean, default: false },
    // IP forms only: IPID may be left blank (e.g. NCC MERP, which also audits patients without an IPID).
    // The server then creates a visit ID NOIP-<UHID>-<YYYYMMDD>-<DEPT> in its place.
    ipidOptional: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('FormTemplate', formTemplateSchema);


