import { useEffect, useState, useCallback } from 'react'
import { useParams, Link } from 'react-router-dom'
import { apiClient } from '../../api/client'
import { useAuth } from '../../context/AuthContext'

const DRAFT_KEY_PREFIX = 'form_draft_'
// Most drugs one NCC MERP prescription audit can hold (keep in sync with ChecklistItem.MAX_DRUGS)
const MAX_DRUGS = 50
// Columns always shown, as on the paper sheet; the grid widens when more drugs are entered
const MIN_DRUG_COLUMNS = 10

const emptyAnswer = () => ({ yesNoNa: '', responseValue: '', remarks: '', affectedDrugs: [] })
const answerFromDraft = (draftAns) =>
  draftAns
    ? {
        yesNoNa: draftAns.yesNoNa || '',
        responseValue: draftAns.responseValue || '',
        remarks: draftAns.remarks || '',
        affectedDrugs: Array.isArray(draftAns.affectedDrugs) ? draftAns.affectedDrugs : [],
      }
    : emptyAnswer()

// Whole number 1..MAX_DRUGS from a DRUG_COUNT answer, else 0
const parseDrugCount = (value) => {
  const n = Number(String(value ?? '').trim())
  return Number.isInteger(n) && n >= 1 && n <= MAX_DRUGS ? n : 0
}

const AGE_UNITS = ['Years', 'Months', 'Days']
const SEXES = ['Male', 'Female', 'Other']

// AGE_SEX answers are stored as text, e.g. "45 Years / Male". Also reads older free text such as "45/M".
const parseAgeSex = (value) => {
  const text = String(value || '').trim()
  const unit = text.match(/(year|month|day)s?/i)?.[1]?.toLowerCase()
  const sex = text.match(/(?:^|[^a-z])(female|male|other|f|m)$/i)?.[1]?.toLowerCase()
  return {
    age: text.match(/^\d{1,3}/)?.[0] || '',
    unit: AGE_UNITS.find((u) => unit && u.toLowerCase().startsWith(unit)) || 'Years',
    sex: SEXES.find((s) => sex && s.toLowerCase().startsWith(sex)) || '',
  }
}
const formatAgeSex = ({ age, unit, sex }) => [age && `${age} ${unit}`, sex].filter(Boolean).join(' / ')

// DATE answers are stored as DD-MM-YYYY so reports read naturally; the date input needs YYYY-MM-DD
const swapDate = (value, pattern) => {
  const m = String(value || '').match(pattern)
  return m ? `${m[3]}-${m[2]}-${m[1]}` : ''
}
const toInputDate = (value) => swapDate(value, /^(\d{2})-(\d{2})-(\d{4})$/)
const fromInputDate = (value) => swapDate(value, /^(\d{4})-(\d{2})-(\d{2})$/)
const todayInputDate = () => new Intl.DateTimeFormat('en-CA').format(new Date())

export function Form() {
  const { formTemplateId } = useParams()
  const { user } = useAuth()
  const [formTemplate, setFormTemplate] = useState(null)
  const [department, setDepartment] = useState(null)
  const [items, setItems] = useState([])
  const [answers, setAnswers] = useState({})
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [uhid, setUhid] = useState('')
  const [ipid, setIpid] = useState('IP0001')
  const [patientName, setPatientName] = useState('')
  const [loadingUhidLookup, setLoadingUhidLookup] = useState(false)
  const [existingIpidMode, setExistingIpidMode] = useState(false)
  const [existingIpidAdmissionUhid, setExistingIpidAdmissionUhid] = useState('') // UHID from admission when IPID was loaded
  const [ipidExistsMessage, setIpidExistsMessage] = useState('')
  const [loadingIpidLookup, setLoadingIpidLookup] = useState(false)
  const [ward, setWard] = useState('')
  const [unitNo, setUnitNo] = useState('')
  const [unitChief, setUnitChief] = useState('')
  const [chiefDoctors, setChiefDoctors] = useState([])
  const [wards, setWards] = useState([])
  const [units, setUnits] = useState([])
  const [departments, setDepartments] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [showSuccessModal, setShowSuccessModal] = useState(false)
  const [submittedUHID, setSubmittedUHID] = useState('')
  const [submittedPatientName, setSubmittedPatientName] = useState('')
  const [duplicateExists, setDuplicateExists] = useState(false)
  const [checkingDuplicate, setCheckingDuplicate] = useState(false)
  const [duplicateMessage, setDuplicateMessage] = useState('')
  const [lastDuplicateSubmittedAt, setLastDuplicateSubmittedAt] = useState(null) // for 24h countdown
  const [duplicateCountdown, setDuplicateCountdown] = useState('') // fallback text
  const [countdownTimer, setCountdownTimer] = useState(null) // { h, m, s } remaining time, updates every second when in 24h cooldown
  const [uhidNameMismatch, setUhidNameMismatch] = useState(null) // Set only on Submit when UHID exists with different patient name
  const [showRestoreDraftModal, setShowRestoreDraftModal] = useState(false)
  const [draftToRestore, setDraftToRestore] = useState(null)
  const [lastDraftSavedAt, setLastDraftSavedAt] = useState(null)

  // Draft helpers
  const getDraftKey = useCallback(() => {
    const uid = user?.id || user?._id || 'anon'
    return `${DRAFT_KEY_PREFIX}${formTemplateId}_${uid}`
  }, [formTemplateId, user])

  const saveDraft = useCallback(() => {
    const key = getDraftKey()
    const draft = {
      uhid,
      ipid,
      patientName,
      ward,
      unitNo,
      unitChief,
      answers,
      formTemplateId,
      formName: formTemplate?.name,
      savedAt: new Date().toISOString(),
    }
    try {
      localStorage.setItem(key, JSON.stringify(draft))
      setLastDraftSavedAt(new Date().toISOString())
    } catch (e) {
      console.warn('Failed to save draft:', e)
    }
  }, [getDraftKey, uhid, ipid, patientName, ward, unitNo, unitChief, answers, formTemplateId, formTemplate?.name])

  const clearDraft = useCallback(() => {
    try {
      localStorage.removeItem(getDraftKey())
    } catch (e) {
      console.warn('Failed to clear draft:', e)
    }
  }, [getDraftKey])

  const loadDraft = useCallback(() => {
    try {
      const raw = localStorage.getItem(getDraftKey())
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  }, [getDraftKey])

  // Unsaved changes: any user input in patient info or checklist (every field included for draft)
  const hasUnsavedChanges =
    uhid.trim() ||
    ipid.trim() ||
    patientName.trim() ||
    ward.trim() ||
    unitNo.trim() ||
    unitChief.trim() ||
    Object.values(answers).some(
      (a) =>
        (a?.yesNoNa && String(a.yesNoNa).trim()) ||
        (a?.responseValue && String(a.responseValue).trim()) ||
        (a?.remarks && String(a.remarks).trim()) ||
        (Array.isArray(a?.affectedDrugs) && a.affectedDrugs.length > 0)
    )

  // Auto-save draft (debounced) for every form/field change so local draft is always up to date
  useEffect(() => {
    if (!formTemplateId || !getDraftKey() || showRestoreDraftModal) return
    if (!hasUnsavedChanges || items.length === 0) return

    const timeoutId = setTimeout(() => {
      saveDraft()
    }, 800)

    return () => clearTimeout(timeoutId)
  }, [formTemplateId, hasUnsavedChanges, items.length, showRestoreDraftModal, uhid, ipid, patientName, ward, unitNo, unitChief, answers, getDraftKey, saveDraft])

  // Clear "Draft saved" indicator after 2.5s
  useEffect(() => {
    if (!lastDraftSavedAt) return
    const t = setTimeout(() => setLastDraftSavedAt(null), 2500)
    return () => clearTimeout(t)
  }, [lastDraftSavedAt])

  // beforeunload for refresh/close (in-app navigation is not blocked; use data router + useBlocker if needed)
  useEffect(() => {
    const handler = (e) => {
      if (hasUnsavedChanges) e.preventDefault()
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [hasUnsavedChanges])

  // Audit date/time are set on the backend only (auto-fetched on submit)
  // UHID is entered manually from OP card - no database lookup needed
  // Patient record will be created automatically when form is submitted

  useEffect(() => {
    ;(async () => {
      if (!formTemplateId) {
        setLoading(false)
        return
      }

      setLoading(true)
      setLoadError(null)
      setMessage('')

      try {
        console.log('Loading form template: meow meow meow', formTemplateId)
        
        // Load form template and wards/units first
        const [form, wardsUnits] = await Promise.all([
          apiClient.get(`/form-templates/${formTemplateId}`),
          apiClient.get('/admissions/wards-and-units'),
        ])
        console.log('Form template loaded:', form, wardsUnits)
        setFormTemplate(form)
        // Forms with an optional IPID start blank, not with the IP0001 example
        if (form?.ipidOptional) setIpid('')
        setWards(wardsUnits?.wards || [])
        setUnits(wardsUnits?.units || [])

        // Load Unit Chief list: prefer chief users (User Management), fallback to chief-doctors (production compatibility)
        let chiefs = []
        try {
          chiefs = await apiClient.get('/auth/users/chiefs') || []
        } catch (chiefsErr) {
          console.warn('Chief users endpoint failed, trying chief-doctors fallback:', chiefsErr?.response?.status, chiefsErr?.message)
          try {
            chiefs = await apiClient.get('/chief-doctors?isActive=true') || []
          } catch (fallbackErr) {
            console.warn('Chief doctors fallback also failed:', fallbackErr?.message)
          }
        }
        setChiefDoctors(Array.isArray(chiefs) ? chiefs : [])

        // Check if form is assigned to chief's department
        if (user?.role === 'chief' && form) {
          // Get user's department
          let userDeptId = null
          if (user?.department) {
            userDeptId = typeof user.department === 'object' 
              ? (user.department.id || user.department._id) 
              : user.department
          }
          
          // Check if form is assigned to chief's department
          if (userDeptId && form.departments) {
            const formDeptIds = form.departments.map(d => 
              typeof d === 'object' ? (d._id?.toString() || d.id?.toString()) : d.toString()
            )
            const userDeptIdStr = userDeptId.toString()
            
            if (!formDeptIds.includes(userDeptIdStr)) {
              // Form is not assigned to chief's department
              const depts = await apiClient.get('/departments')
              const userDept = depts.find(d => d._id?.toString() === userDeptIdStr)
              const formDepts = depts.filter(d => formDeptIds.includes(d._id?.toString()))
              
              setLoadError(
                `This form is not assigned to your department (${userDept?.name || 'Unknown'}). ` +
                `It is currently assigned to: ${formDepts.map(d => d.name).join(', ') || 'No departments'}. ` +
                `Please contact your administrator to assign this form to your department, or select a form from the navigation menu that is available to you.`
              )
              setLoading(false)
              return
            }
          }
        }

        // Get user's department - handle both object and string formats
        let userDeptId = null
        if (user?.department) {
          userDeptId = typeof user.department === 'object' 
            ? (user.department.id || user.department._id) 
            : user.department
          console.log('User department ID:', userDeptId)
        }

        // For admin users or if no department, try to get department from form
        if (!userDeptId && user?.role === 'admin' && form.departments && form.departments.length > 0) {
          // Admin can use first department from form
          userDeptId = typeof form.departments[0] === 'object' 
            ? (form.departments[0]._id || form.departments[0].id)
            : form.departments[0]
          console.log('Admin using form department:', userDeptId)
        }

        if (!userDeptId && (user?.role === 'auditor' || user?.role === 'chief')) {
          setLoadError('No department assigned. Please contact your administrator.')
          setLoading(false)
          return
        }

        // Get departments list
        const depts = await apiClient.get('/departments')
        const userDept = userDeptId 
          ? depts.find((d) => {
              const dId = d._id?.toString() || d._id
              const uId = userDeptId?.toString() || userDeptId
              return dId === uId
            }) || null
          : null
        setDepartment(userDept)
        setDepartments((depts || []).filter((d) => d.isActive !== false))
        console.log('User department found:', userDept)

        // Load checklist items for this form template
        if (userDeptId) {
          try {
            console.log(`[DEBUG] Loading checklist items for department: ${userDeptId}, formTemplate: ${formTemplateId}`)
            const checklist = await apiClient.get(
              `/checklists/department/${userDeptId}?formTemplateId=${formTemplateId}`
            )
            console.log('[DEBUG] Checklist items response:', checklist)
            console.log('[DEBUG] Checklist items loaded:', checklist?.length || 0)
            
            if (!checklist || !Array.isArray(checklist)) {
              console.warn('[DEBUG] Invalid checklist response:', checklist)
              setItems([])
              setAnswers({})
              setMessage('Warning: Invalid response from server. Please check backend logs.')
              return
            }
            
            setItems(checklist || [])

            // Initialize answers - all empty, no defaults
            const init = {}
            if (checklist && Array.isArray(checklist) && checklist.length > 0) {
              checklist.forEach((it) => {
                init[it._id] = emptyAnswer()
              })
            } else {
              // No items found: form has no checklist items yet (admin adds them in Form Builder)
              if (user?.role === 'chief') {
                setLoadError(
                  `No checklist items for this form. Add items in Form Builder (Admin) or contact your administrator.`
                )
                setLoading(false)
                return
              } else {
                setMessage('No checklist items for this form. Add items in Form Builder (Admin) or contact your administrator.')
              }
            }
            setAnswers(init)

            // Auto-restore draft so every field value persists after refresh or navigating away
            try {
              const key = `${DRAFT_KEY_PREFIX}${formTemplateId}_${user?.id || user?._id || 'anon'}`
              const raw = localStorage.getItem(key)
              if (raw) {
                const draft = JSON.parse(raw)
                if (draft.formTemplateId === formTemplateId) {
                  setUhid(draft.uhid || '')
                  const draftIpid = draft.ipid || ''
                  const digits = draftIpid.replace(/^IP/i, '').replace(/\D/g, '')
                  if (form?.ipidOptional) setIpid(digits ? 'IP' + digits : '')
                  else setIpid(draftIpid && draftIpid.toUpperCase().startsWith('IP') ? 'IP' + (digits || '0') : 'IP0001')
                  setPatientName(draft.patientName || '')
                  setWard(draft.ward || '')
                  setUnitNo(draft.unitNo || '')
                  setUnitChief(draft.unitChief || '')
                  const merged = {}
                  ;(checklist || []).forEach((it) => {
                    merged[it._id] = answerFromDraft(draft.answers?.[it._id])
                  })
                  setAnswers(merged)
                }
              }
            } catch {}
          } catch (checklistErr) {
            console.error('[DEBUG] Error loading checklist items:', checklistErr)
            console.error('[DEBUG] Error details:', {
              message: checklistErr.message,
              response: checklistErr.response?.data,
              status: checklistErr.response?.status,
              statusText: checklistErr.response?.statusText
            })
            // For chiefs, show error instead of empty form
            if (user?.role === 'chief') {
              const errorMsg = checklistErr.response?.data?.message || checklistErr.message || 'Unknown error'
              setLoadError(
                `Unable to load checklist items for this form. ${errorMsg}. Please contact your administrator.`
              )
              setLoading(false)
              return
            }
            
            setItems([])
            setAnswers({})
            const errorMsg = checklistErr.response?.data?.message || checklistErr.message || 'Unknown error'
            setMessage(`Could not load checklist items: ${errorMsg}. Please contact your administrator.`)
          }
        } else {
          // No department, but still show form (admin case)
          setItems([])
          setAnswers({})
        }
        
        setLoading(false)
      } catch (err) {
        console.error('[ERROR] Error loading form:', err)
        console.error('[ERROR] Error response:', err.response)
        console.error('[ERROR] Error status:', err.response?.status)
        console.error('[ERROR] Error data:', err.response?.data)
        
        let errorMsg = err.response?.data?.message || err.response?.data?.error || err.message || 'Error loading form'
        
        // Handle HTML error responses (backend not running or route not found)
        if (typeof errorMsg === 'string' && errorMsg.includes('<!DOCTYPE html>')) {
          errorMsg = 'Backend server error. Please ensure the backend server is running and restart it if needed.'
        } else if (err.response?.status === 404) {
          errorMsg = 'Form template not found. The form may have been deleted or the ID is invalid.'
          setFormTemplate(null)
        } else if (err.response?.status === 401) {
          errorMsg = 'Authentication failed. Please log in again.'
        } else if (err.response?.status === 403) {
          errorMsg = 'You do not have permission to access this form.'
        } else if (err.response?.status === 500) {
          errorMsg = `Server error: ${errorMsg}. Please check the backend console for details.`
        }
        
        setLoadError(`Error loading form: ${errorMsg}. Please try again.`)
        setLoading(false)
      }
    })()
  }, [formTemplateId, user])


  // Clear UHID name mismatch warning when user edits UHID or Patient Name (so they can correct and submit)
  useEffect(() => {
    if (uhidNameMismatch) setUhidNameMismatch(null)
  }, [uhid, patientName])

  // UHID onBlur: fetch patient name by UHID
  const handleUhidBlur = async () => {
    const trimmed = uhid.trim().toUpperCase()
    if (!trimmed) return
    setLoadingUhidLookup(true)
    try {
      const res = await apiClient.get(`/audits/patient-by-uhid/${encodeURIComponent(trimmed)}`)
      if (res?.exists && res.patientName) setPatientName(res.patientName)
    } catch (e) {
      console.warn('UHID lookup failed', e)
    } finally {
      setLoadingUhidLookup(false)
    }
  }

  // Some IP forms (e.g. NCC MERP) let the IPID be left blank; the server then makes a visit ID
  const ipidOptional = formTemplate?.patientType !== 'OP' && Boolean(formTemplate?.ipidOptional)
  const ipidBlank = ['', 'IP'].includes(ipid.trim().toUpperCase())

  // IPID: enforce "IP" prefix + digits only
  const handleIpidChange = (e) => {
    let raw = e.target.value.toUpperCase()
    if (!raw.startsWith('IP')) raw = 'IP' + raw
    const after = raw.replace(/^IP/, '')
    const digits = after.replace(/\D/g, '')
    // An optional IPID can be cleared completely
    setIpid(digits === '' ? (ipidOptional ? '' : 'IP') : 'IP' + digits)
  }

  // IPID valid = "IP" + at least one digit (e.g. IP0001)
  const ipidInvalid = !(ipidOptional && ipidBlank) && ipid.trim() !== '' && !/^IP\d+$/i.test(ipid.trim())
  // IPID is globally unique: when loaded admission's UHID doesn't match form UHID, block submit
  const ipidUhidMismatch = existingIpidMode && existingIpidAdmissionUhid && uhid.trim() !== '' && uhid.trim().toUpperCase() !== existingIpidAdmissionUhid

  // IPID onBlur: if admission exists, fetch and lock patient/ward/unit fields; when UHID matches, show "IPID already exists for this UHID"
  const handleIpidBlur = async () => {
    const normalized = ipid.trim().toUpperCase()
    if (!normalized || normalized === 'IP' || normalized === 'IP0') return
    setLoadingIpidLookup(true)
    setIpidExistsMessage('')
    try {
      const adm = await apiClient.get(`/admissions/ipid/${encodeURIComponent(normalized)}`)
      if (adm) {
        if (adm.patient?.patientName) setPatientName(adm.patient.patientName)
        if (adm.ward) setWard(adm.ward)
        if (adm.unitNo) setUnitNo(adm.unitNo)
        const admissionUhid = (adm.uhid || adm.patient?.uhid || '').toString().trim().toUpperCase()
        setExistingIpidAdmissionUhid(admissionUhid)
        setExistingIpidMode(true)
        const formUhid = uhid.trim().toUpperCase()
        if (formUhid && admissionUhid && formUhid === admissionUhid) {
          setIpidExistsMessage('IPID already exists for this UHID. Data loaded; fields are locked.')
        } else {
          setIpidExistsMessage('This IPID already exists. Data loaded. Enter a new IPID to fill a new admission.')
        }
      }
    } catch (err) {
      if (err.response?.status === 404) {
        setExistingIpidMode(false)
        setIpidExistsMessage('')
        setExistingIpidAdmissionUhid('')
      }
    } finally {
      setLoadingIpidLookup(false)
    }
  }

  // When UHID changes and we're in existing-IPID mode, update message to "IPID already exists for this UHID" when they match
  useEffect(() => {
    if (!existingIpidMode || !existingIpidAdmissionUhid) return
    const formUhid = uhid.trim().toUpperCase()
    if (formUhid && formUhid === existingIpidAdmissionUhid) {
      setIpidExistsMessage('IPID already exists for this UHID. Data loaded; fields are locked.')
    } else if (formUhid && formUhid !== existingIpidAdmissionUhid) {
      setIpidExistsMessage(`IPID is unique. This IPID is already used for UHID ${existingIpidAdmissionUhid}. Use that UHID only for this existing admission, or enter a new IPID.`)
    } else {
      setIpidExistsMessage('This IPID already exists. Data loaded. Enter a new IPID to fill a new admission.')
    }
  }, [existingIpidMode, existingIpidAdmissionUhid, uhid])

  // OP forms have no IPID, ward or unit: the Department dropdown (a DEPARTMENT item) replaces them in the patient details
  const isOpForm = formTemplate?.patientType === 'OP'
  const opDepartmentItem = isOpForm ? items.find((it) => it.responseType === 'DEPARTMENT') : null
  const opDepartment = opDepartmentItem ? answers[opDepartmentItem._id]?.responseValue || '' : ''

  // Check for duplicate submission when UHID and IPID are entered (use same department as submit: form's department)
  useEffect(() => {
    const checkDuplicate = async () => {
      if (!uhid.trim() || !(isOpForm ? opDepartment : ipid.trim() || ipidOptional) || loading) {
        setDuplicateExists(false)
        setDuplicateMessage('')
        setLastDuplicateSubmittedAt(null)
        setDuplicateCountdown('')
        setCountdownTimer(null)
        return
      }

      let departmentIdForCheck = null
      if (user?.department) {
        const userDeptId = typeof user.department === 'object' 
          ? (user.department.id || user.department._id) 
          : user.department
        // Backend uses form's department when user's dept is not in form's departments (e.g. auditor MRD submitting OG form)
        if (formTemplate?.departments?.length) {
          const formDeptIds = formTemplate.departments.map((d) => (d && (d._id || d.id) ? String(d._id || d.id) : String(d)))
          const userDeptStr = String(userDeptId)
          departmentIdForCheck = formDeptIds.includes(userDeptStr) ? userDeptId : (formTemplate.departments[0]._id || formTemplate.departments[0].id || formTemplate.departments[0])
        } else {
          departmentIdForCheck = userDeptId
        }
      }
      if (!user?.department && user?.role === 'admin' && formTemplate?.departments?.length) {
        departmentIdForCheck = formTemplate.departments[0]._id || formTemplate.departments[0].id || formTemplate.departments[0]
      }

      if (!departmentIdForCheck) {
        setDuplicateExists(false)
        setDuplicateMessage('')
        setLastDuplicateSubmittedAt(null)
        setDuplicateCountdown('')
        setCountdownTimer(null)
        return
      }

      setCheckingDuplicate(true)
      try {
        const params = new URLSearchParams({
          uhid: uhid.trim().toUpperCase(),
          departmentId: departmentIdForCheck,
        })
        if (isOpForm) params.set('opDepartment', opDepartment)
        else if (ipidOptional && ipidBlank) params.set('noIpid', '1')
        else params.set('ipid', ipid.trim().toUpperCase())
        if (formTemplateId) params.set('formTemplateId', formTemplateId)
        const response = await apiClient.get(`/audits/check-duplicate?${params.toString()}`)
        
        if (response.exists) {
          setDuplicateExists(true)
          const submittedAt = response.submittedAt ? new Date(response.submittedAt) : null
          setLastDuplicateSubmittedAt(submittedAt)
          const submittedDate = submittedAt
            ? submittedAt.toLocaleString('en-GB', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit'
              })
            : 'previously'
          const submittedBy = response.submittedBy?.name || 'another user'
          const baseMsg = response.message || 'For this same checklist, wait 24 hours from your last submission. You can submit a different checklist (another form/department) for this UHID+IPID at any time.'
          setDuplicateMessage(
            submittedAt
              ? `${baseMsg} Last submitted by ${submittedBy} on ${submittedDate}.`
              : baseMsg
          )
        } else {
          setDuplicateExists(false)
          setDuplicateMessage('')
          setLastDuplicateSubmittedAt(null)
          setDuplicateCountdown('')
          setCountdownTimer(null)
        }
      } catch (err) {
        console.error('Error checking duplicate:', err)
        setDuplicateExists(false)
        setDuplicateMessage('')
        setLastDuplicateSubmittedAt(null)
        setDuplicateCountdown('')
        setCountdownTimer(null)
      } finally {
        setCheckingDuplicate(false)
      }
    }

    // Debounce the check to avoid too many API calls
    const timeoutId = setTimeout(() => {
      checkDuplicate()
    }, 500) // Wait 500ms after user stops typing

    return () => clearTimeout(timeoutId)
  }, [uhid, ipid, user, loading, formTemplateId, formTemplate, isOpForm, opDepartment, ipidOptional, ipidBlank])

  // 24h countdown: update every second when duplicate exists; when elapsed, allow submit again
  useEffect(() => {
    if (!duplicateExists || !lastDuplicateSubmittedAt) {
      setDuplicateCountdown('')
      setCountdownTimer(null)
      return
    }
    const nextAllowedAt = new Date(lastDuplicateSubmittedAt.getTime() + 24 * 60 * 60 * 1000)
    const update = () => {
      const now = new Date()
      const remainingMs = nextAllowedAt.getTime() - now.getTime()
      if (remainingMs <= 0) {
        setDuplicateCountdown('You can submit this checklist now.')
        setCountdownTimer(null)
        setDuplicateExists(false)
        setLastDuplicateSubmittedAt(null)
        setDuplicateMessage('')
        return
      }
      const h = Math.floor(remainingMs / (1000 * 60 * 60))
      const m = Math.floor((remainingMs % (1000 * 60 * 60)) / (1000 * 60))
      const s = Math.floor((remainingMs % (1000 * 60)) / 1000)
      setCountdownTimer({ h, m, s })
      setDuplicateCountdown(`Submit again in ${h}h ${m}m ${s}s`)
    }
    update()
    const interval = setInterval(update, 1000)
    return () => clearInterval(interval)
  }, [duplicateExists, lastDuplicateSubmittedAt])

  // Reset form to new mode
  const resetToNewForm = () => {
    setUhid('')
    setIpid(ipidOptional ? '' : 'IP0001')
    setPatientName('')
    setWard('')
    setUnitNo('')
    setUnitChief('')
    setMessage('')
    setDuplicateExists(false)
    setDuplicateMessage('')
    setLastDuplicateSubmittedAt(null)
    setDuplicateCountdown('')
    setCountdownTimer(null)
    setUhidNameMismatch(null)
    setExistingIpidMode(false)
    setExistingIpidAdmissionUhid('')
    setIpidExistsMessage('')
    clearDraft()
    const init = {}
    items.forEach((it) => {
      init[it._id] = emptyAnswer()
    })
    setAnswers(init)
  }

  const handleSaveDraftAndLeave = () => {
    saveDraft()
  }

  const handleDiscardAndLeave = () => {
    resetToNewForm()
    clearDraft()
  }

  const handleRestoreDraft = () => {
    if (!draftToRestore) return
    setUhid(draftToRestore.uhid || '')
    const draftIpid = draftToRestore.ipid || ''
    const digits = draftIpid.replace(/^IP/i, '').replace(/\D/g, '')
    if (ipidOptional) setIpid(digits ? 'IP' + digits : '')
    else setIpid(draftIpid && draftIpid.toUpperCase().startsWith('IP') ? (digits === '' ? 'IP' : 'IP' + digits) : draftIpid || 'IP0001')
    setPatientName(draftToRestore.patientName || '')
    setWard(draftToRestore.ward || '')
    setUnitNo(draftToRestore.unitNo || '')
    setUnitChief(draftToRestore.unitChief || '')
    // Merge draft answers with current items (form structure may have changed)
    const merged = {}
    items.forEach((it) => {
      merged[it._id] = answerFromDraft(draftToRestore.answers?.[it._id])
    })
    setAnswers(merged)
    setExistingIpidMode(false)
    setExistingIpidAdmissionUhid('')
    setIpidExistsMessage('')
    setDraftToRestore(null)
    setShowRestoreDraftModal(false)
  }

  const handleDiscardDraft = () => {
    clearDraft()
    setDraftToRestore(null)
    setShowRestoreDraftModal(false)
  }

  // Group items by section
  const itemsBySection = items.filter((it) => it !== opDepartmentItem).reduce((acc, item) => {
    const section = item.section || 'Other'
    if (!acc[section]) acc[section] = []
    acc[section].push(item)
    return acc
  }, {})

  const updateAnswer = (id, field, value) => {
    setAnswers((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || {}), [field]: value },
    }))
  }

  // Drug grid (NCC MERP prescription audit): the DRUG_COUNT answer sets how many drug columns are usable
  const drugCountItem = items.find((it) => it.responseType === 'DRUG_COUNT')
  const hasDrugGrid = items.some((it) => it.responseType === 'DRUG_MATRIX')
  const drugCount = drugCountItem ? parseDrugCount(answers[drugCountItem._id]?.responseValue) : (hasDrugGrid ? MAX_DRUGS : 0)
  // NO answers beyond the current drug count are kept in state but ignored (e.g. after lowering the count)
  const activeDrugs = (id) => (answers[id]?.affectedDrugs || []).filter((d) => d <= drugCount)
  const drugColumns = Array.from({ length: Math.max(MIN_DRUG_COLUMNS, drugCount) }, (_, i) => i + 1)
  const medicationErrorCount = items
    .filter((it) => it.responseType === 'DRUG_MATRIX')
    .reduce((sum, it) => sum + activeDrugs(it._id).length, 0)

  const toggleDrug = (id, drugNo) => {
    setAnswers((prev) => {
      const current = prev[id]?.affectedDrugs || []
      const next = current.includes(drugNo) ? current.filter((d) => d !== drugNo) : [...current, drugNo].sort((a, b) => a - b)
      return { ...prev, [id]: { ...(prev[id] || emptyAnswer()), affectedDrugs: next } }
    })
  }

  const buildItemPayload = (it) => {
    const answer = answers[it._id] || emptyAnswer()
    if (it.responseType === 'DRUG_MATRIX') {
      const drugs = activeDrugs(it._id)
      const value = drugs.length ? 'NO' : 'YES'
      // Server recomputes these; sent so the payload reads the same as other items
      return { checklistItemId: it._id, responseValue: value, yesNoNa: value, remarks: drugs.length ? `Error in Drug ${drugs.join(', ')}` : '', affectedDrugs: drugs }
    }
    const { affectedDrugs: _unused, ...rest } = answer
    // Save only what the field shows, not leftover free text from an older draft
    if (it.responseType === 'AGE_SEX') rest.responseValue = formatAgeSex(parseAgeSex(rest.responseValue))
    if (it.responseType === 'DATE') rest.responseValue = fromInputDate(toInputDate(rest.responseValue))
    return { checklistItemId: it._id, ...rest }
  }

  const isDrugGridSection = (sectionName) => {
    const sectionItems = itemsBySection[sectionName] || []
    return sectionItems.length > 0 && sectionItems.every((it) => it.responseType === 'DRUG_MATRIX')
  }

  // Paper-style grid: questions down the side, drugs across. Each cell is YES (good) until tapped to NO (issue in that drug)
  const renderDrugGridSection = (sectionName) => {
    const rows = [...itemsBySection[sectionName]].sort((a, b) => a.order - b.order)
    const sectionErrors = rows.reduce((sum, it) => sum + activeDrugs(it._id).length, 0)
    return (
      <div key={sectionName} className="bg-white/95 backdrop-blur-md rounded-2xl shadow-xl border border-indigo-200/50 overflow-hidden">
        <div className="bg-slate-50 border-b border-slate-200 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
          <h3 className="font-semibold text-sm text-slate-900">{sectionName}</h3>
          <span className={`text-xs font-semibold px-2 py-0.5 rounded ${sectionErrors ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
            {sectionErrors} {sectionErrors === 1 ? 'error' : 'errors'}
          </span>
        </div>
        {!drugCount && (
          <p className="px-4 py-2 text-xs text-amber-800 bg-amber-50 border-b border-amber-200">
            Enter {drugCountItem ? `"${drugCountItem.label}"` : 'the number of drugs'} above to enable the drug columns.
          </p>
        )}
        <div className="overflow-x-auto -mx-2 sm:mx-0">
          <table className="w-full" style={{ minWidth: `${280 + drugColumns.length * 48}px` }}>
            <thead className="bg-slate-100 border-b-2 border-slate-200">
              <tr>
                <th className="text-left px-2 sm:px-3 py-2 font-bold text-[10px] sm:text-xs text-slate-700 uppercase tracking-wide w-10">#</th>
                <th className="text-left px-2 sm:px-3 py-2 font-bold text-[10px] sm:text-xs text-slate-700 uppercase tracking-wide sticky left-0 z-10 bg-slate-100 min-w-[150px] sm:min-w-[260px]">Checklist question</th>
                {drugColumns.map((n) => (
                  <th
                    key={n}
                    className={`text-center px-1 py-2 font-bold text-[10px] sm:text-xs w-12 border-l border-slate-200 ${n <= drugCount ? 'text-slate-700' : 'text-slate-300'}`}
                  >
                    Drug<br />{n}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((it, idx) => {
                const issueDrugs = activeDrugs(it._id)
                const rowBg = issueDrugs.length ? 'bg-red-50' : idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'
                return (
                  <tr key={it._id} className={`${rowBg} hover:bg-blue-50 transition-colors`}>
                    <td className="px-2 sm:px-3 py-2 align-middle text-slate-500 font-medium">{it.order}</td>
                    <td className="px-2 sm:px-3 py-2 align-middle text-xs sm:text-sm font-medium text-slate-800 sticky left-0 z-10 bg-inherit">{it.label}</td>
                    {drugColumns.map((n) => {
                      if (n > drugCount) {
                        return <td key={n} className="text-center align-middle border-l border-slate-100 text-slate-300">–</td>
                      }
                      const isIssue = issueDrugs.includes(n)
                      return (
                        <td key={n} className="text-center align-middle border-l border-slate-100 px-1 py-1">
                          <button
                            type="button"
                            onClick={() => toggleDrug(it._id, n)}
                            aria-label={`${it.label} Drug ${n}: ${isIssue ? 'No' : 'Yes'}`}
                            className={`w-10 py-1.5 rounded text-xs font-bold border transition-colors ${
                              isIssue
                                ? 'bg-red-600 border-red-600 text-white hover:bg-red-700'
                                : 'bg-green-50 border-green-300 text-green-700 hover:bg-green-100'
                            }`}
                          >
                            {isIssue ? 'No' : 'Yes'}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="px-4 py-2 text-[11px] text-slate-500 border-t border-slate-200">
          Yes = good, No = issue. Every drug starts as Yes: tap it to change to No where there is an issue. Leave Yes if the question does not apply.
        </p>
      </div>
    )
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    
    if (!uhid.trim()) {
      setMessage('Please enter UHID')
      return
    }

    if (isOpForm && !opDepartment) {
      setMessage('Please select the Department')
      return
    }
    if (!isOpForm && !ipidOptional && !ipid.trim()) {
      setMessage('Please enter IPID (In-Patient ID)')
      return
    }
    // IPID must be "IP" followed by at least one digit (e.g. IP0001), unless it is optional and left blank
    if (!isOpForm && !(ipidOptional && ipidBlank) && !/^IP\d+$/i.test(ipid.trim())) {
      setMessage('IPID must be IP followed by numbers (e.g. IP0001)')
      return
    }
    if (!patientName.trim()) {
      setMessage('Please enter Patient Name')
      return
    }
    if (!isOpForm && !ward.trim()) {
      setMessage('Please enter Ward')
      return
    }
    if (!isOpForm && !unitNo.trim()) {
      setMessage('Please enter Unit No')
      return
    }

    if (!formTemplateId) {
      setMessage('Missing form information. Please refresh the page.')
      return
    }

    // Check UHID vs patient name only when user clicks Submit (show warning only then)
    setUhidNameMismatch(null)
    setMessage('')
    try {
      const res = await apiClient.get(`/audits/patient-by-uhid/${encodeURIComponent(uhid.trim().toUpperCase())}`)
      if (res.exists && res.patientName) {
        const existing = (res.patientName || '').trim().toUpperCase()
        const entered = patientName.trim().toUpperCase()
        if (existing && entered && existing !== entered) {
          setUhidNameMismatch({ existingName: res.patientName })
          setMessage(
            `This UHID is already registered with patient name "${res.patientName}". UHID is unique per patient — use the correct patient name or verify the UHID.`
          )
          return
        }
      }
    } catch (err) {
      console.warn('UHID patient check failed', err)
    }

    // Get user department ID
    let userDeptId = null
    if (user?.department) {
      userDeptId = typeof user.department === 'object' 
        ? (user.department.id || user.department._id) 
        : user.department
    }
    
    if (!userDeptId && user?.role === 'user') {
      setMessage('No department assigned. Please contact your administrator.')
      return
    }

    if (drugCountItem && hasDrugGrid && !drugCount) {
      setMessage(`Please enter "${drugCountItem.label}" as a whole number from 1 to ${MAX_DRUGS}`)
      return
    }

    // Validate responses (YES_NO can be stored in responseValue or yesNoNa)
    for (const it of items) {
      const answer = answers[it._id]
      const responseType = it.responseType || 'YES_NO'
      // Drug grid rows are always answered: every drug is YES unless changed to NO
      if (responseType === 'DRUG_MATRIX') continue
      const value = (answer?.responseValue || answer?.yesNoNa || '').toString().trim()
      
      // Validate mandatory items
      if (it.isMandatory) {
        if (!value) {
          setMessage(`Response is required for mandatory item: ${it.label}`)
          setSubmitting(false)
          return
        }
      }
      
      // Validate that remarks are provided when NO is selected (for YES_NO type)
      if (responseType === 'YES_NO' && value.toUpperCase() === 'NO' && (!answer?.remarks || !String(answer.remarks || '').trim())) {
        setMessage(`Remarks are required when "NO" is selected for: ${it.label}`)
        setSubmitting(false)
        return
      }
      
      // Validate TEXT type has content if mandatory
      if (responseType === 'TEXT' && it.isMandatory && (!answer?.responseValue || !answer.responseValue.trim())) {
        setMessage(`Text response is required for: ${it.label}`)
        setSubmitting(false)
        return
      }
    }

    setSubmitting(true)
    setMessage('')
    try {
      // Use form's department (form tag) for logs/reports; fallback to user's department
      let departmentIdForSubmit = userDeptId
      if (formTemplate?.departments?.length) {
        const formDeptIds = formTemplate.departments.map((d) => d && (d._id || d.id) ? String(d._id || d.id) : String(d))
        const userDeptStr = userDeptId ? String(userDeptId) : ''
        departmentIdForSubmit = formDeptIds.includes(userDeptStr) ? userDeptId : (formTemplate.departments[0]._id || formTemplate.departments[0].id || formTemplate.departments[0])
      }
      const payload = {
        departmentId: departmentIdForSubmit,
        formTemplateId: formTemplateId,
        uhid: uhid.trim(),
        patientName: patientName.trim(),
        // OP forms: the server fills these in from the chosen department
        // A blank optional IPID is sent empty; the server makes a visit ID
        ...(isOpForm ? {} : { ipid: ipidOptional && ipidBlank ? '' : ipid.trim(), ward: ward.trim(), unitNo: unitNo.trim() }),
        unitChief: unitChief.trim(),
        items: items.map(buildItemPayload),
      }
      
      // Create new submission
      await apiClient.post('/audits', payload)
      clearDraft()
      // Show success popup
      setSubmittedUHID(uhid.trim())
      setSubmittedPatientName(patientName.trim())
      setShowSuccessModal(true)
      // Reset form
      resetToNewForm()
    } catch (err) {
      const errorMsg = err.response?.data?.message || 'Failed to submit form'
      if (errorMsg.includes('wait 24 hours') || errorMsg.includes('same checklist form')) {
        setMessage(errorMsg)
      } else if (errorMsg.includes('No Duplicate IPID') || errorMsg.includes('already been submitted')) {
        setMessage('For the same checklist form, please wait 24 hours from your last submission. You can submit a different form for this admission at any time.')
      } else if (errorMsg.includes('UHID is already registered') || errorMsg.includes('unique per patient')) {
        setMessage(errorMsg)
      } else if (errorMsg.includes('UHID already exists') || errorMsg.includes('duplicate')) {
        setMessage('This UHID already exists in the system. Please verify the UHID or contact admin.')
      } else {
        setMessage(errorMsg)
      }
    } finally {
      setSubmitting(false)
    }
  }

  // Shown under IPID, or under Department on OP forms
  const duplicateNotice = (
    <>
      {checkingDuplicate && (
        <div className="text-xs text-indigo-600 mt-1.5 flex items-center gap-2">
          <span className="inline-block animate-spin rounded-full h-3 w-3 border-2 border-indigo-600 border-t-transparent"></span>
          Checking for existing submission...
        </div>
      )}
      {(duplicateExists || duplicateCountdown || countdownTimer) && (duplicateMessage || duplicateCountdown || countdownTimer) && (
        <div className="mt-2 p-3 bg-red-50 border-2 border-red-300 rounded-md text-xs text-red-800">
          <div className="font-bold mb-1 flex items-center gap-1">
            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
            </svg>
            {duplicateExists ? 'Same checklist: wait 24 hours' : 'You can submit now'}
          </div>
          {duplicateMessage && <div className="leading-relaxed">{duplicateMessage}</div>}
          {countdownTimer && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-red-700 font-medium">Time remaining:</span>
              <div className="flex items-center gap-1.5">
                <span className="inline-flex flex-col items-center bg-red-200 rounded-lg px-3 py-1.5 min-w-[3rem]">
                  <span className="text-lg font-bold font-mono tabular-nums text-red-900">{String(countdownTimer.h).padStart(2, '0')}</span>
                  <span className="text-[10px] uppercase text-red-700 font-semibold">hrs</span>
                </span>
                <span className="text-red-600 font-bold">:</span>
                <span className="inline-flex flex-col items-center bg-red-200 rounded-lg px-3 py-1.5 min-w-[3rem]">
                  <span className="text-lg font-bold font-mono tabular-nums text-red-900">{String(countdownTimer.m).padStart(2, '0')}</span>
                  <span className="text-[10px] uppercase text-red-700 font-semibold">min</span>
                </span>
                <span className="text-red-600 font-bold">:</span>
                <span className="inline-flex flex-col items-center bg-red-200 rounded-lg px-3 py-1.5 min-w-[3rem]">
                  <span className="text-lg font-bold font-mono tabular-nums text-red-900">{String(countdownTimer.s).padStart(2, '0')}</span>
                  <span className="text-[10px] uppercase text-red-700 font-semibold">sec</span>
                </span>
              </div>
            </div>
          )}
          {duplicateCountdown && !countdownTimer && (
            <div className="mt-2 font-mono font-semibold text-red-900 bg-red-100/80 rounded px-2 py-1 inline-block">
              {duplicateCountdown}
            </div>
          )}
        </div>
      )}
    </>
  )

  // Show loading state
  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-6">
        <div className="bg-white rounded-2xl shadow-xl border-2 border-indigo-200 p-8 sm:p-12 text-center">
          <div className="inline-block animate-spin rounded-full h-12 w-12 border-4 border-indigo-200 border-t-indigo-600 mb-4" />
          <h2 className="text-xl font-semibold text-slate-800 mb-2">Loading form...</h2>
          <p className="text-slate-600 text-sm">Please wait while we load the checklist.</p>
        </div>
      </div>
    )
  }

  // Show error state
  if (loadError) {
    return (
      <div className="max-w-7xl mx-auto space-y-6 px-4 py-6">
        <div className="bg-white/95 backdrop-blur-md border border-indigo-200/50 rounded-2xl shadow-xl px-5 py-4 sm:py-5">
          <h1 className="text-2xl font-semibold text-slate-900 mb-2">Form Access Restricted</h1>
          <p className="text-sm text-slate-600">Unable to access this form</p>
        </div>
        
        <div className="bg-white rounded-xl shadow-sm border border-amber-200 p-6">
          <div className="flex items-start gap-4">
            <div className="text-4xl">📋</div>
            <div className="flex-1">
              <h3 className="text-lg font-bold text-slate-800 mb-2">Access Denied</h3>
              <p className="text-slate-700 mb-4 leading-relaxed">{loadError}</p>
              
              {user?.role === 'chief' && (
                <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-4 mt-4">
                  <p className="text-sm font-semibold text-slate-900 mb-2">What you can do:</p>
                  <ul className="text-sm text-slate-700 space-y-1 list-disc list-inside">
                    <li>Check the navigation menu for forms assigned to your department</li>
                    <li>Contact your administrator to assign this form to your department</li>
                    <li>Use the "Department Logs" page to view submissions from your department</li>
                  </ul>
                </div>
              )}
              
              {formTemplate && (
                <div className="mt-4 pt-4 border-t border-slate-200">
                  <p className="text-sm text-slate-600">
                    <span className="font-semibold">Form:</span> {formTemplate.name}
                  </p>
                  {formTemplate.description && (
                    <p className="text-sm text-slate-600 mt-1">
                      <span className="font-semibold">Description:</span> {formTemplate.description}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        
        <div className="flex gap-4">
          <Link
            to="/"
            className="px-6 py-3 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white font-medium rounded-lg shadow-sm transition-colors"
          >
            ← Back to Dashboard
          </Link>
          <Link
            to="/admin/department-logs"
            className="px-6 py-3 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-medium rounded-lg transition-colors"
          >
            View Department Logs
          </Link>
        </div>
      </div>
    )
  }

  // Show not found state
  if (!formTemplate) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-6">
        <div className="bg-white rounded-2xl shadow-xl border-2 border-amber-200 p-8 text-center">
          <div className="text-4xl mb-3">📋</div>
          <h2 className="text-xl font-semibold text-slate-800 mb-2">Form not found</h2>
          <p className="text-slate-600 mb-4">Please select a valid form from the sidebar or dashboard.</p>
          <Link
            to="/"
            className="inline-block px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-lg"
          >
            ← Back to Dashboard
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-7xl mx-auto space-y-4 px-4 py-4">
      {/* Page header - form name and back link */}
      <div className="bg-white/95 backdrop-blur-md rounded-2xl shadow-xl border border-indigo-200/50 px-5 py-4 sm:py-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <Link
              to="/"
              className="text-sm font-medium text-indigo-600 hover:text-indigo-800 mb-2 inline-block"
            >
              ← Back to Dashboard
            </Link>
            <h1 className="text-2xl sm:text-3xl font-semibold text-slate-900">{formTemplate.name}</h1>
            {formTemplate.description && (
              <p className="text-slate-600 text-sm mt-1">{formTemplate.description}</p>
            )}
          </div>
          <div className="flex flex-col items-end gap-1.5">
            <div className="flex items-center gap-2">
              <div className="text-xs text-slate-500">Checklist items: {items.length}</div>
              {hasUnsavedChanges && (
                <button
                  type="button"
                  onClick={resetToNewForm}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline"
                >
                  Start fresh
                </button>
              )}
            </div>
            {lastDraftSavedAt && (
              <div className="flex items-center gap-1.5 text-xs text-emerald-600 bg-emerald-50 px-2 py-1 rounded-md border border-emerald-200">
                <svg className="w-3.5 h-3.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                </svg>
                Draft saved
              </div>
            )}
          </div>
        </div>
      </div>

      {message && (
        <div
          className={`px-4 py-3 rounded-lg shadow-sm border-2 flex items-start gap-3 ${
            message.includes('successfully') || message.includes('Success')
              ? 'bg-green-50 border-green-300 text-green-800'
              : message.includes('Error') || message.includes('error') || message.includes('failed')
              ? 'bg-red-50 border-red-300 text-red-800'
              : 'bg-blue-50 border-blue-300 text-blue-800'
          }`}
        >
          {message.includes('successfully') || message.includes('Success') ? (
            <svg className="w-5 h-5 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
            </svg>
          ) : message.includes('Error') || message.includes('error') || message.includes('failed') ? (
            <svg className="w-5 h-5 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
            </svg>
          ) : (
            <svg className="w-5 h-5 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
            </svg>
          )}
          <span className="text-sm font-medium flex-1">{message}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Patient Information Section */}
        <div className="bg-white/95 backdrop-blur-md rounded-2xl shadow-xl border border-indigo-200/50 overflow-hidden">
          <div className="bg-slate-50 border-b border-slate-200 px-4 py-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Patient Information <span className="text-red-500">*</span>
              <span className="text-xs font-normal text-slate-600 ml-2">{ipidOptional ? '(All fields are mandatory except IPID)' : '(All fields are mandatory)'}</span>
            </h3>
          </div>
          <div className="px-4 pt-3">
            {existingIpidMode && (
              <div className="mb-4 p-3 bg-red-50 border-2 border-red-400 rounded-lg text-sm text-red-900 flex items-start gap-2">
                <svg className="w-5 h-5 shrink-0 mt-0.5 text-red-600" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                </svg>
                <div>
                  <div className="font-semibold">
                    {ipidUhidMismatch
                      ? `IPID is unique. This IPID is already used for UHID ${existingIpidAdmissionUhid}. Use that UHID only for this existing admission, or enter a new IPID.`
                      : 'This IPID already exists. Patient details are loaded and the fields below are locked.'}
                  </div>
                  {!ipidUhidMismatch && (
                    <>
                      <p className="text-xs mt-2 text-red-800 font-normal">
                        With the same UHID+IPID you can submit a <strong>different checklist</strong> (another form/department) at any time. For this <strong>same checklist</strong>, you can submit again 24 hours after your last submission.
                      </p>
                      <div className="mt-3 pt-3 border-t border-red-300">
                        <span className="text-xs font-semibold text-red-800 block mb-2">
                          {countdownTimer ? 'Remaining time (live) until you can submit this checklist again:' : duplicateCountdown ? '24h wait:' : 'Same-checklist 24h timer:'}
                        </span>
                        {countdownTimer ? (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="inline-flex flex-col items-center bg-red-200 rounded-lg px-3 py-1.5 min-w-[2.75rem]">
                              <span className="text-base font-bold font-mono tabular-nums text-red-900">{String(countdownTimer.h).padStart(2, '0')}</span>
                              <span className="text-[10px] uppercase text-red-700 font-semibold">hrs</span>
                            </span>
                            <span className="text-red-600 font-bold">:</span>
                            <span className="inline-flex flex-col items-center bg-red-200 rounded-lg px-3 py-1.5 min-w-[2.75rem]">
                              <span className="text-base font-bold font-mono tabular-nums text-red-900">{String(countdownTimer.m).padStart(2, '0')}</span>
                              <span className="text-[10px] uppercase text-red-700 font-semibold">min</span>
                            </span>
                            <span className="text-red-600 font-bold">:</span>
                            <span className="inline-flex flex-col items-center bg-red-200 rounded-lg px-3 py-1.5 min-w-[2.75rem]">
                              <span className="text-base font-bold font-mono tabular-nums text-red-900">{String(countdownTimer.s).padStart(2, '0')}</span>
                              <span className="text-[10px] uppercase text-red-700 font-semibold">sec</span>
                            </span>
                          </div>
                        ) : checkingDuplicate ? (
                          <p className="text-xs text-red-700">Checking...</p>
                        ) : (
                          <p className="text-xs font-semibold text-red-800">
                            {duplicateCountdown || 'You can submit this checklist now (no submission in the last 24 hours).'}
                          </p>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
            <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-start gap-2">
              <svg className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92z" clipRule="evenodd" />
              </svg>
              <div>
                <span className="font-semibold">UHID is unique</span> (one per patient).{' '}
                {isOpForm ? (
                  <>This checklist is for OP patients, so no IPID or ward is needed. For the same patient and department, wait 24 hours before submitting it again.</>
                ) : ipidOptional ? (
                  <><span className="font-semibold">IPID is optional</span> for this checklist: leave it blank if the patient has none. If you enter one, it must belong to this UHID. For the same checklist, wait 24 hours before submitting again for the same patient.</>
                ) : (
                  <><span className="font-semibold">IPID is unique</span> (one per admission). The same UHID can have multiple IPIDs (multiple admissions). Same UHID+IPID can be used for different forms; for the same checklist form, wait 24 hours before submitting again.</>
                )}
              </div>
            </div>
          </div>
          <div className="p-4 pt-0">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  UHID <span className="text-red-500">*</span>
                  <span className="ml-1 text-[10px] font-normal text-slate-500">(Enter from OP Card)</span>
                </label>
                <input
                  type="text"
                  value={uhid}
                  onChange={(e) => setUhid(e.target.value.toUpperCase())}
                  onBlur={handleUhidBlur}
                  placeholder="Enter UHID from OP Card"
                  className={`w-full border rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-all ${
                    duplicateExists ? 'border-red-500 bg-red-50' : 'border-slate-300 hover:border-slate-400'
                  }`}
                  required
                  disabled={duplicateExists}
                />
                {loadingUhidLookup && (
                  <p className="text-xs text-indigo-600 mt-1 flex items-center gap-1">
                    <span className="inline-block animate-spin rounded-full h-3 w-3 border-2 border-indigo-600 border-t-transparent" />
                    Fetching patient name...
                  </p>
                )}
              </div>
              {!isOpForm && (
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  IPID {!ipidOptional && <span className="text-red-500">*</span>}
                  <span className="ml-1 text-[10px] font-normal text-slate-500">(In-Patient ID{ipidOptional ? ', optional' : ''})</span>
                </label>
                <input
                  type="text"
                  value={ipid}
                  onChange={handleIpidChange}
                  onBlur={handleIpidBlur}
                  placeholder={ipidOptional ? 'Optional: IP + numbers (e.g. IP0001)' : 'IP + numbers (e.g. IP0001)'}
                  className={`w-full border rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-all font-mono ${
                    duplicateExists ? 'border-red-500 bg-red-50' : ipidInvalid ? 'border-amber-500 bg-amber-50' : 'border-slate-300 hover:border-slate-400'
                  }`}
                  required={!ipidOptional}
                  pattern="[iI][pP][0-9]+"
                  title="IP followed by numbers (e.g. IP0001)"
                  disabled={duplicateExists}
                  aria-invalid={ipidInvalid}
                />
                {ipidInvalid && (
                  <p className="text-xs text-amber-700 mt-1">
                    IPID must be IP followed by numbers (e.g. IP0001)
                  </p>
                )}
                {loadingIpidLookup && (
                  <p className="text-xs text-indigo-600 mt-1 flex items-center gap-1">
                    <span className="inline-block animate-spin rounded-full h-3 w-3 border-2 border-indigo-600 border-t-transparent" />
                    Checking IPID...
                  </p>
                )}
                {ipidExistsMessage && (
                  <div className={`mt-2 p-3 rounded-md text-xs ${ipidUhidMismatch ? 'bg-red-50 border-2 border-red-400 text-red-900' : 'bg-amber-50 border border-amber-300 text-amber-900'}`}>
                    {ipidUhidMismatch && (
                      <span className="font-semibold flex items-center gap-1 mb-1">
                        <svg className="w-4 h-4 text-red-600 shrink-0" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                        </svg>
                        IPID is unique
                      </span>
                    )}
                    {ipidExistsMessage}
                  </div>
                )}
                {duplicateNotice}
              </div>
              )}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Patient Name <span className="text-red-500">*</span>
                </label>
                {uhidNameMismatch && (
                  <div className="mt-2 p-3 bg-amber-50 border-2 border-amber-300 rounded-md text-xs text-amber-900">
                    <div className="font-bold mb-1 flex items-center gap-1">
                      <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92z" clipRule="evenodd" />
                      </svg>
                      UHID already registered with a different patient name
                    </div>
                    <div className="leading-relaxed">
                      This UHID is already in the system with patient name <strong>"{uhidNameMismatch.existingName}"</strong>. UHID is unique per patient. Use the correct name or verify the UHID.
                    </div>
                  </div>
                )}
                <input
                  type="text"
                  value={patientName}
                  onChange={(e) => setPatientName(e.target.value)}
                  className={`w-full border rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-all ${
                    duplicateExists || existingIpidMode ? 'border-red-500 bg-red-50' : 'border-slate-300 hover:border-slate-400'
                  } ${existingIpidMode ? 'bg-slate-100' : ''}`}
                  placeholder="Enter Patient Name"
                  required
                  disabled={duplicateExists || existingIpidMode}
                />
              </div>
              {opDepartmentItem && (
                <div className="space-y-1.5">
                  <label htmlFor="op-department" className="block text-xs font-semibold text-slate-700">
                    {opDepartmentItem.label} <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="op-department"
                    value={opDepartment}
                    onChange={(e) => updateAnswer(opDepartmentItem._id, 'responseValue', e.target.value)}
                    className={`w-full border rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-all ${
                      duplicateExists ? 'border-red-500 bg-red-50' : 'border-slate-300 hover:border-slate-400'
                    }`}
                    required
                  >
                    <option value="">Select Department</option>
                    {departments.map((d) => (
                      <option key={d._id} value={d.name}>{d.name}</option>
                    ))}
                  </select>
                  {duplicateNotice}
                </div>
              )}
              {!isOpForm && (
              <>
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Ward <span className="text-red-500">*</span>
                </label>
                <select
                  value={ward}
                  onChange={(e) => setWard(e.target.value)}
                  className={`w-full border rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-all ${
                    duplicateExists || existingIpidMode ? 'border-red-500 bg-red-50' : 'border-slate-300 hover:border-slate-400'
                  } ${existingIpidMode ? 'bg-slate-100' : ''}`}
                  required
                  disabled={duplicateExists || existingIpidMode}
                >
                  <option value="">Select Ward</option>
                  {wards.map((w) => (
                    <option key={w} value={w}>{w}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Unit No <span className="text-red-500">*</span>
                </label>
                <select
                  value={unitNo}
                  onChange={(e) => setUnitNo(e.target.value)}
                  className={`w-full border rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-all ${
                    duplicateExists || existingIpidMode ? 'border-red-500 bg-red-50' : 'border-slate-300 hover:border-slate-400'
                  } ${existingIpidMode ? 'bg-slate-100' : ''}`}
                  required
                  disabled={duplicateExists || existingIpidMode}
                >
                  <option value="">Select Unit No</option>
                  {units.map((u) => (
                    <option key={u} value={u}>{u}</option>
                  ))}
                </select>
              </div>
              </>
              )}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Unit Chief <span className="text-red-500">*</span>
                </label>
                <select
                  value={unitChief}
                  onChange={(e) => setUnitChief(e.target.value)}
                  className={`w-full border rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-all ${
                    duplicateExists || existingIpidMode ? 'border-red-500 bg-red-50' : 'border-slate-300 hover:border-slate-400'
                  } ${existingIpidMode ? 'bg-slate-100' : ''}`}
                  required
                  disabled={duplicateExists || existingIpidMode}
                >
                  <option value="">Select Unit Chief</option>
                  {chiefDoctors.map((chief) => (
                    <option key={chief._id} value={chief.name}>
                      {chief.name} {chief.designation && `- ${chief.designation}`}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* Checklist Sections */}
        {Object.keys(itemsBySection).length === 0 ? (
          <div className="bg-white/95 backdrop-blur-md rounded-2xl shadow-xl border border-indigo-200/50 p-6 text-center">
            <div className="text-slate-400 mb-2">
              <svg className="w-12 h-12 mx-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </div>
            <p className="text-sm text-slate-500 font-medium">No checklist items available for this form.</p>
          </div>
        ) : (
          Object.keys(itemsBySection)
            .sort()
            .map((sectionName) => isDrugGridSection(sectionName) ? renderDrugGridSection(sectionName) : (
              <div key={sectionName} className="bg-white/95 backdrop-blur-md rounded-2xl shadow-xl border border-indigo-200/50 overflow-hidden">
                {/* Section Header */}
                <div className="bg-slate-50 border-b border-slate-200 px-4 py-3">
                  <h3 className="font-semibold text-sm text-slate-900">
                    {sectionName}
                  </h3>
                </div>

                {/* Table Layout */}
                <div className="overflow-x-auto -mx-2 sm:mx-0">
                  <table className="w-full min-w-[640px]">
                    <thead className="bg-slate-100 border-b-2 border-slate-200">
                      <tr>
                        <th className="text-left px-2 sm:px-4 py-2 sm:py-3 font-bold text-[10px] sm:text-xs text-slate-700 uppercase tracking-wide w-12">#</th>
                        <th className="text-left px-2 sm:px-4 py-2 sm:py-3 font-bold text-[10px] sm:text-xs text-slate-700 uppercase tracking-wide w-[35%]">Checklist Item</th>
                        <th className="text-center px-2 sm:px-4 py-2 sm:py-3 font-bold text-[10px] sm:text-xs text-slate-700 uppercase tracking-wide w-[15%] min-w-[150px]">Response</th>
                        <th className="text-left px-2 sm:px-4 py-2 sm:py-3 font-bold text-[10px] sm:text-xs text-slate-700 uppercase tracking-wide w-[25%]">Remarks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {itemsBySection[sectionName]
                        .sort((a, b) => a.order - b.order)
                        .map((it, idx) => {
                          const responseType = it.responseType || 'YES_NO'
                          const currentValue = answers[it._id]?.responseValue || answers[it._id]?.yesNoNa || ''
                          const isTextType = ['TEXT', 'DRUG_COUNT', 'DEPARTMENT', 'AGE_SEX', 'DATE'].includes(responseType)
                          const ageSex = responseType === 'AGE_SEX' ? parseAgeSex(currentValue) : null
                          const setAgeSex = (change) => updateAnswer(it._id, 'responseValue', formatAgeSex({ ...ageSex, ...change }))

                          return (
                            <tr key={it._id} className={`hover:bg-blue-50 transition-colors ${idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'}`}>
                              <td className="px-2 sm:px-4 py-2 sm:py-3 align-top text-slate-500 font-medium">{idx + 1}</td>
                              <td className="px-2 sm:px-4 py-2 sm:py-3 align-top">
                                <div className="font-semibold text-xs sm:text-sm text-slate-800 mb-1">{it.label}</div>
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[10px] text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
                                    {it.departmentScope === 'ALL' ? 'All departments' : it.department?.name || 'Dept specific'}
                                  </span>
                                  {it.isMandatory && (
                                    <span className="px-2 py-0.5 bg-red-100 text-red-700 rounded text-[10px] font-semibold">
                                      Mandatory
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-2 sm:px-4 py-2 sm:py-3 align-middle" colSpan={isTextType ? 3 : 1}>
                                {/* Handle different response types */}
                                {responseType === 'DRUG_COUNT' ? (
                                  <div className="flex items-center gap-4 flex-wrap">
                                    <input
                                      type="number"
                                      min={1}
                                      max={MAX_DRUGS}
                                      step={1}
                                      inputMode="numeric"
                                      className="border-2 border-blue-300 rounded-md w-28 px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-blue-50 transition-all"
                                      value={answers[it._id]?.responseValue || ''}
                                      onChange={(e) => updateAnswer(it._id, 'responseValue', e.target.value)}
                                      placeholder={`1–${MAX_DRUGS}`}
                                      required={it.isMandatory}
                                    />
                                    {hasDrugGrid && (
                                      <button
                                        type="button"
                                        onClick={() => updateAnswer(it._id, 'responseValue', String(drugCount + 1))}
                                        disabled={drugCount >= MAX_DRUGS}
                                        className="border border-indigo-300 bg-indigo-50 text-indigo-700 rounded-md px-3 py-2 text-sm font-semibold hover:bg-indigo-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                                      >
                                        + Add drug
                                      </button>
                                    )}
                                    {hasDrugGrid && (
                                      <span className="text-sm font-semibold text-slate-700">
                                        No. of Medication Errors:{' '}
                                        <span className={medicationErrorCount ? 'text-red-600' : 'text-green-700'}>{medicationErrorCount}</span>
                                      </span>
                                    )}
                                  </div>
                                ) : responseType === 'AGE_SEX' ? (
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <input
                                      type="number"
                                      min={0}
                                      max={ageSex.unit === 'Years' ? 120 : 999}
                                      step={1}
                                      inputMode="numeric"
                                      aria-label="Age"
                                      placeholder="Age"
                                      className="border-2 border-blue-300 rounded-md w-24 px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-blue-50 transition-all disabled:opacity-50"
                                      value={ageSex.age}
                                      onChange={(e) => setAgeSex({ age: e.target.value.replace(/\D/g, '').slice(0, 3) })}
                                      required={it.isMandatory}
                                    />
                                    <select
                                      aria-label="Age unit"
                                      className="border-2 border-blue-300 rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-blue-50 transition-all disabled:opacity-50"
                                      value={ageSex.unit}
                                      onChange={(e) => setAgeSex({ unit: e.target.value })}
                                      disabled={!ageSex.age}
                                    >
                                      {AGE_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                                    </select>
                                    <select
                                      aria-label="Sex"
                                      className="border-2 border-blue-300 rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-blue-50 transition-all disabled:opacity-50"
                                      value={ageSex.sex}
                                      onChange={(e) => setAgeSex({ sex: e.target.value })}
                                      required={it.isMandatory}
                                    >
                                      <option value="">Select Sex</option>
                                      {SEXES.map((s) => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                  </div>
                                ) : responseType === 'DATE' ? (
                                  <input
                                    type="date"
                                    min="2000-01-01"
                                    max={todayInputDate()}
                                    aria-label={it.label}
                                    className="border-2 border-blue-300 rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-blue-50 transition-all disabled:opacity-50"
                                    value={toInputDate(currentValue)}
                                    onChange={(e) => updateAnswer(it._id, 'responseValue', fromInputDate(e.target.value))}
                                    required={it.isMandatory}
                                  />
                                ) : responseType === 'DEPARTMENT' ? (
                                  <select
                                    className="border-2 border-slate-300 rounded-md w-full max-w-md px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white transition-all"
                                    value={currentValue}
                                    onChange={(e) => updateAnswer(it._id, 'responseValue', e.target.value)}
                                    required={it.isMandatory}
                                  >
                                    <option value="">Select Department</option>
                                    {departments.map((d) => (
                                      <option key={d._id} value={d.name}>{d.name}</option>
                                    ))}
                                  </select>
                                ) : responseType === 'TEXT' ? (
                                  <textarea
                                    className="border-2 border-blue-300 rounded-md w-full px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-blue-50 resize-y min-h-[100px] transition-all"
                                    value={answers[it._id]?.responseValue || ''}
                                    onChange={(e) => {
                                      updateAnswer(it._id, 'responseValue', e.target.value)
                                      updateAnswer(it._id, 'yesNoNa', '')
                                    }}
                                    placeholder={it.isMandatory ? "Enter text about the patient (required)*" : "Enter text about the patient"}
                                    required={it.isMandatory}
                                    rows={4}
                                  />
                                ) : responseType === 'MULTI_SELECT' ? (
                                  <select
                                    className="border-2 border-slate-300 rounded-md w-full px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white transition-all"
                                    value={currentValue}
                                    onChange={(e) => {
                                      updateAnswer(it._id, 'responseValue', e.target.value)
                                      updateAnswer(it._id, 'yesNoNa', e.target.value)
                                    }}
                                    required={it.isMandatory}
                                  >
                                    <option value="">Select an option</option>
                                    {it.responseOptions && it.responseOptions.split(',').map((opt, idx) => (
                                      <option key={idx} value={opt.trim()}>
                                        {opt.trim()}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <div className="flex items-center justify-center gap-3 flex-nowrap">
                                    {['YES', 'NO', 'N/A'].map((opt) => (
                                      <label key={opt} className="flex items-center gap-1.5 cursor-pointer group shrink-0">
                                        <input
                                          type="radio"
                                          name={`resp_${it._id}`}
                                          value={opt}
                                          checked={currentValue === opt}
                                          onChange={(e) => {
                                            const val = e.target.value
                                            updateAnswer(it._id, 'responseValue', val)
                                            updateAnswer(it._id, 'yesNoNa', val === 'YES' || val === 'NO' ? val : '')
                                            if (val === 'YES' || val === 'N/A') {
                                              updateAnswer(it._id, 'remarks', '')
                                            }
                                          }}
                                          className="w-4 h-4 text-blue-600 border-2 border-slate-300 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
                                        />
                                        <span className="text-sm font-medium text-slate-700 group-hover:text-blue-600 transition-colors whitespace-nowrap">{opt}</span>
                                      </label>
                                    ))}
                                  </div>
                                )}
                              </td>
                              {!isTextType && (
                                <>
                                  <td className="px-4 py-3 align-top">
                                    {responseType === 'YES_NO' && currentValue === 'NO' ? (
                                      <input
                                        type="text"
                                        className="border-2 border-blue-300 rounded-md w-full px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-blue-50 transition-all"
                                        value={answers[it._id]?.remarks || ''}
                                        onChange={(e) => updateAnswer(it._id, 'remarks', e.target.value)}
                                        placeholder="Remarks required when NO"
                                        required
                                      />
                                    ) : (
                                      <span className="text-xs text-slate-400 italic">—</span>
                                    )}
                                  </td>
                                </>
                              )}
                            </tr>
                          )
                        })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
        )}

        {/* Submit Button */}
        {Object.keys(itemsBySection).length > 0 && (
          <div className="bg-white/95 backdrop-blur-md rounded-2xl shadow-xl border border-indigo-200/50 p-4 flex justify-end gap-3">
            <button
              type="button"
              onClick={resetToNewForm}
              className="px-6 py-2.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-medium rounded-lg transition-all text-sm"
            >
              Reset Form
            </button>
            <button
              type="submit"
              disabled={submitting || duplicateExists || !!uhidNameMismatch || checkingDuplicate || ipidUhidMismatch}
              className="bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white font-semibold px-8 py-2.5 rounded-lg transition-all disabled:opacity-60 disabled:cursor-not-allowed shadow-sm text-sm flex items-center gap-2"
            >
              {submitting ? (
                <>
                  <span className="inline-block animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent"></span>
                  Submitting...
                </>
              ) : duplicateExists ? (
                <>
                  <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                  </svg>
                  Duplicate - Cannot Submit
                </>
              ) : uhidNameMismatch ? (
                <>
                  <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92z" clipRule="evenodd" />
                  </svg>
                  UHID name mismatch — correct patient name or UHID
                </>
              ) : (
                <>
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  </svg>
                  Submit Form
                </>
              )}
            </button>
          </div>
        )}
      </form>

      {/* Success Modal */}
      {showSuccessModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 p-4">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6">
            <div className="text-center">
              <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-green-100 mb-4">
                <svg className="h-6 w-6 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <h3 className="text-lg font-bold text-slate-800 mb-2">Form Submitted Successfully!</h3>
              <div className="text-sm text-slate-600 mb-4 space-y-1">
                <p><span className="font-semibold">UHID:</span> {submittedUHID}</p>
                <p><span className="font-semibold">Patient Name:</span> {submittedPatientName}</p>
              </div>
              <button
                onClick={() => {
                  setShowSuccessModal(false)
                  setSubmittedUHID('')
                  setSubmittedPatientName('')
                }}
                className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white font-semibold px-6 py-2 rounded-lg transition-colors shadow-sm"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

