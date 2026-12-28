import GradeProgressPage from '../gradeProgress/GradeProgressPage';
import { Link } from 'react-router-dom';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { useTenantSchool } from '../../hooks/useTenantSchool';
import { useSchoolRequestGuard } from '../../hooks/useSchoolRequestGuard';
import { SystemAdminSchoolSelector } from '../../components/SystemAdminSchoolSelector';
import type { RoleKey } from '../../types';
import { ACADEMIC_MANAGEMENT_ROLES, GRADE_MANAGEMENT_ROLES, SCHOOL_MANAGEMENT_ROLES, hasRole } from '../../lib/rbac';
import {
  getGrades, getStudentGrades, initializeStudentGrades, initializeSectionGrades,
  updateGrade, bulkUpdateGrades, getGradeHistory, getGradeSettings, updateGradeSettings,
  getStudents, getClasses, getSections, getSubjects, getStudentSubjects, getStudentAcademicOutcome,
  saveStudentDecisionPoints
} from '../../lib/api';
import { parseGradeNumber, toArabicDigits } from '../../lib/arabicDigits';
import type { GradeCalculationSettings } from '../../lib/gradeCalculations';
import { displayGradeStatus } from '../../lib/gradePresentation';
import { createPerKeyTaskQueue, mergeUpdatedRow } from '../../lib/perKeyTaskQueue';
import { GradePoliciesTab } from './GradePoliciesTab';
import {
  teacherGradeClassOptions,
  teacherGradeSectionOptions,
  teacherGradeSubjectOptions,
  type TeacherGradeScopeAssignment,
} from '../../lib/gradeScope';
import {
  gradeInputColumns,
  gradeSchemeSummary,
  normalizeGradeSchemeSettings,
  RAW_GRADE_FIELD_LABELS,
  validateGradeSchemeSettings,
  type GradeEnabledFlag,
  type GradeTermInputMode,
  type RawGradeField,
} from '../../lib/gradeScheme';
import {
  Calculator, Save, Loader2, AlertCircle, CheckCircle, Search, User, Users,
  Settings, History, BookOpen, ChevronDown, ChevronUp
} from 'lucide-react';

/* ─── Shared helpers ─── */
function displayNum(n: number | null | undefined): string {
  if (n === null || n === undefined) return '';
  return toArabicDigits(String(n));
}

function statusBadge(status: string | null) {
  if (!status) return <span className="text-gray-400">—</span>;
  const cls =
    status === 'ناجح' ? 'bg-emerald-100 text-emerald-700' :
    status === 'راسب' ? 'bg-red-100 text-red-700' :
    status === 'مكمل' ? 'bg-amber-100 text-amber-700' :
    status === 'معفو' ? 'bg-indigo-100 text-indigo-700' :
    'bg-gray-100 text-gray-700';
  return <span className={`px-2 py-0.5 rounded-md text-xs font-semibold ${cls}`}>{status}</span>;
}

/* ─── Types ─── */
interface GradeRecord {
  id: number;
  student_id?: number;
  school_id: number;
  student_subject_id: number;
  first_term_grade: number | null;
  first_month: number | null;
  second_month: number | null;
  second_term_grade: number | null;
  third_month: number | null;
  fourth_month: number | null;
  mid_year_exam: number | null;
  final_exam: number | null;
  completion_exam: number | null;
  first_term_average: number | null;
  second_term_average: number | null;
  annual_effort: number | null;
  final_grade: number | null;
  grade_after_completion: number | null;
  effective_grade: number | null;
  result_status: string | null;
  exemption_status: number;
  revision: number;
  notes: string | null;
  is_active: number;
  student_name?: string;
  student_number?: string;
  subject_name?: string;
  class_name?: string;
  section_name?: string;
  subject_id?: number;
}

interface StudentRecord {
  id: number;
  full_name: string;
  student_number: string;
  class_id: number | null;
  section_id: number | null;
}

interface ClassRecord { id: number; name: string; }
interface SectionRecord { id: number; name: string; class_id: number; }
interface SubjectRecord { id: number; name: string; class_id: number | null; section_id: number | null; }

interface GradeSettings extends GradeCalculationSettings {
  id?: number;
  school_id: number;
  general_exemption_average_grade: number;
  general_exemption_min_subject_grade: number;
  first_term_formula?: string;
  second_term_formula?: string;
  annual_effort_formula?: string;
  final_grade_formula?: string;
  completion_formula?: string;
  effective_formula?: string;
}

interface AuditRecord {
  id: number;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  changed_by_name: string | null;
  change_reason: string | null;
  created_at: string;
}

type TabKey = 'student' | 'section' | 'policies' | 'settings' | 'history';

const DEFAULT_GRADE_SETTINGS_FORM = {
  max_grade: '100',
  passing_grade: '50',
  exemption_grade: '90',
  general_exemption_average_grade: '85',
  general_exemption_min_subject_grade: '75',
  first_term_input_mode: 'monthly' as GradeTermInputMode,
  second_term_input_mode: 'monthly' as GradeTermInputMode,
  mid_year_exam_enabled: 1 as GradeEnabledFlag,
  final_exam_enabled: 1 as GradeEnabledFlag,
  completion_exam_enabled: 1 as GradeEnabledFlag,
};

const TAB_CONFIG: { key: TabKey; label: string; icon: React.ReactNode; roles?: readonly RoleKey[] }[] = [
  { key: 'student', label: 'إدخال درجات طالب', icon: <User size={18} /> },
  { key: 'section', label: 'إدخال درجات شعبة', icon: <Users size={18} />, roles: GRADE_MANAGEMENT_ROLES },
  { key: 'policies', label: 'السياسات السنوية', icon: <BookOpen size={18} />, roles: SCHOOL_MANAGEMENT_ROLES },
  { key: 'settings', label: 'إعدادات الدرجات', icon: <Settings size={18} />, roles: SCHOOL_MANAGEMENT_ROLES },
  { key: 'history', label: 'سجل تعديل الدرجات', icon: <History size={18} />, roles: GRADE_MANAGEMENT_ROLES },
];

function canAccessTab(userRole: RoleKey | undefined, tabRoles?: readonly RoleKey[]): boolean {
  if (!tabRoles || tabRoles.length === 0) return true;
  return hasRole(userRole, tabRoles);
}

export default function GradesPage() {
  const { user } = useAuth();
  const schoolScope = useTenantSchool();
  const { schoolId } = schoolScope;
  const canEditGrades = hasRole(user?.role_key, GRADE_MANAGEMENT_ROLES);
  const canInitializeGrades = hasRole(user?.role_key, ACADEMIC_MANAGEMENT_ROLES);
  const canManagePolicies = hasRole(user?.role_key, SCHOOL_MANAGEMENT_ROLES);
  const visibleTabs = TAB_CONFIG.filter((tab) => canAccessTab(user?.role_key, tab.roles));
  const entryTabs = visibleTabs.filter((tab) => tab.key === 'student' || tab.key === 'section');
  const managementTabs = visibleTabs.filter((tab) => tab.key === 'policies' || tab.key === 'settings' || tab.key === 'history');
  const [activeTab, setActiveTab] = useState<TabKey>('student');
  // Reset to first visible tab if current tab becomes hidden
  const effectiveTab = visibleTabs.find((t) => t.key === activeTab) ? activeTab : visibleTabs[0]?.key || 'student';

  if (user?.role_key === 'parent') return <GradeProgressPage />;
  return (
    <div className="space-y-6" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-primary-50 rounded-lg flex items-center justify-center">
            <Calculator size={20} className="text-primary-600" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-gray-900">الدرجات والحسابات</h1>
            <p className="text-sm text-gray-500">اختر طالبًا أو شعبة؛ أدوات الإعداد والسجل منفصلة عن الإدخال اليومي.</p>
          </div>
        </div>
        {managementTabs.length > 0 && (
          <details className="relative">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
              <Settings size={17} /> أدوات الدرجات <ChevronDown size={16} />
            </summary>
            <div className="absolute left-0 z-20 mt-2 min-w-56 rounded-xl border border-gray-200 bg-white p-1 shadow-lg">
              {managementTabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-right text-sm ${effectiveTab === tab.key ? 'bg-primary-50 font-semibold text-primary-700' : 'text-gray-700 hover:bg-gray-50'}`}
                >
                  {tab.icon}{tab.label}
                </button>
              ))}
            </div>
          </details>
        )}
      </div>

      <SystemAdminSchoolSelector {...schoolScope} />

      {/* Daily grade-entry modes. Administrative tools live in the header menu. */}
      <div className="flex gap-2 border-b border-gray-200">
        {entryTabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`flex items-center gap-2 px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
              effectiveTab === tab.key
                ? 'border-primary-600 text-primary-700'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {effectiveTab === 'student' && <StudentGradesTab schoolId={schoolId} canEdit={canEditGrades} canInitialize={canInitializeGrades} canManagePolicies={canManagePolicies} />}
      {effectiveTab === 'section' && <SectionGradesTab schoolId={schoolId} canInitialize={canInitializeGrades} userRole={user?.role_key} />}
      {effectiveTab === 'policies' && <GradePoliciesTab schoolId={schoolId} />}
      {effectiveTab === 'settings' && <SettingsTab schoolId={schoolId} />}
      {effectiveTab === 'history' && <HistoryTab schoolId={schoolId} />}
    </div>
  );
}

/* ═══════════════════════════════════════
   Tab 1: إدخال درجات طالب
   ═══════════════════════════════════════ */
function StudentGradesTab({ schoolId, canEdit, canInitialize, canManagePolicies }: { schoolId: number | null; canEdit: boolean; canInitialize: boolean; canManagePolicies: boolean }) {
  const captureSchoolRequest = useSchoolRequestGuard(schoolId);
  const gradeRequestId = useRef(0);
  const [gradesVisible, setGradesVisible] = useState(true);
  const [gradesLoaded, setGradesLoaded] = useState(false);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [grades, setGrades] = useState<GradeRecord[]>([]);
  const [settings, setSettings] = useState<GradeSettings | null>(null);
  const [academicOutcome, setAcademicOutcome] = useState<any>(null);
  const [decisionAllocations, setDecisionAllocations] = useState<Record<number, number>>({});
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [initLoading, setInitLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [studentName, setStudentName] = useState('');
  const [gradeSaveQueue] = useState(() => createPerKeyTaskQueue<number>());
  // Latest saved rows, readable from a queued save before React re-renders.
  const savedGrades = useRef<GradeRecord[]>([]);
  savedGrades.current = grades;
  const inputColumns = useMemo(() => settings ? gradeInputColumns(settings) : [], [settings]);

  useEffect(() => {
    gradeRequestId.current++;
    setGradesVisible(true);
    setGradesLoaded(false);
    setStudents([]);
    setSelectedStudentId('');
    setGrades([]);
    setSettings(null);
    setAcademicOutcome(null);
    setDecisionAllocations({});
    setDecisionReason('');
    setStudentName('');
    setLoading(false);
    setInitLoading(false);
    setMessage(null);
    void loadStudents();
  }, [schoolId]);

  async function loadStudents() {
    if (schoolId == null) { setStudents([]); return; }
    const isCurrent = captureSchoolRequest();
    const res = await getStudents(schoolId, null, null);
    if (!isCurrent()) return;
    if (res.data) setStudents(res.data as StudentRecord[]);
  }

  async function loadStudentGrades(studentId: string) {
    const requestId = ++gradeRequestId.current;
    setGrades([]);
    setSettings(null);
    setAcademicOutcome(null);
    setDecisionAllocations({});
    setDecisionReason('');
    setStudentName('');
    setMessage(null);
    setGradesVisible(true);
    setGradesLoaded(false);
    if (!studentId) { setLoading(false); return; }
    const isCurrent = captureSchoolRequest();
    setLoading(true);
    const res = await getStudentGrades(studentId);
    if (!isCurrent() || requestId !== gradeRequestId.current) return;
    if (res.data) {
      setGradesVisible(res.data.grades_visible !== false);
      setGrades(res.data.grades_visible === false ? [] : (res.data.grades || []) as GradeRecord[]);
      setSettings((res.data.settings || null) as GradeSettings | null);
      setAcademicOutcome(res.data.academic_outcome || null);
      setDecisionAllocations(res.data.academic_outcome?.decision_set?.allocations || {});
      setDecisionReason(res.data.academic_outcome?.decision_set?.reason || '');
      setStudentName(res.data.student_name || '');
      setGradesLoaded(true);
    } else if (res.error) {
      setMessage({ text: res.error, type: 'error' });
    }
    setLoading(false);
  }

  async function handleInit() {
    if (!selectedStudentId) { setMessage({ text: 'يرجى اختيار طالب أولاً', type: 'error' }); return; }
    if (schoolId == null || !gradesVisible || !gradesLoaded || loading) return;
    const isCurrent = captureSchoolRequest();
    setInitLoading(true);
    const res = await initializeStudentGrades(selectedStudentId, schoolId);
    if (!isCurrent()) return;
    setInitLoading(false);
    if (res.error) {
      setMessage({ text: res.error, type: 'error' });
    } else {
      setMessage({ text: `تمت تهيئة درجات الطالب بنجاح (تم إنشاء ${toArabicDigits(String(res.data?.created || 0))} وتخطي ${toArabicDigits(String(res.data?.skipped || 0))})`, type: 'success' });
      await loadStudentGrades(selectedStudentId);
    }
    setTimeout(() => setMessage(null), 4000);
  }

  async function handleSaveGrade(grade: GradeRecord, field: RawGradeField | 'notes', value: string) {
    const num = field === 'notes' ? null : parseGradeNumber(value);
    if (num !== null && Number.isNaN(num)) {
      setMessage({ text: `القيمة في حقل ${fieldNameArabic(field)} ليست رقمًا صحيحًا`, type: 'error' });
      setTimeout(() => setMessage(null), 3000);
      return;
    }
    if (field !== 'notes' && num !== null && settings && (num < 0 || num > settings.max_grade)) {
      setMessage({ text: `القيمة يجب أن تكون بين ٠ و ${toArabicDigits(String(settings.max_grade))}`, type: 'error' });
      setTimeout(() => setMessage(null), 3000);
      return;
    }

    if (schoolId == null) return;
    const isCurrent = captureSchoolRequest();
    try {
      await gradeSaveQueue.enqueue(grade.id, async () => {
        if (!isCurrent()) return;
        const saved = savedGrades.current.find(row => row.id === grade.id) ?? grade;
        const payload: Record<string, any> = { [field]: field === 'notes' ? value : num, revision: saved.revision };
        const res = await updateGrade(grade.id, payload, schoolId);
        if (!isCurrent()) return;

        if (res.error) {
          setMessage({ text: res.error, type: 'error' });
          setTimeout(() => setMessage(null), 3000);
          return;
        }

        if (!res.data || Number(res.data.id) !== grade.id) {
          setMessage({ text: 'تعذر تحديث الدرجة من استجابة الخادم', type: 'error' });
          setTimeout(() => setMessage(null), 3000);
          return;
        }

        const updated = { ...res.data, id: Number(res.data.id) } as Partial<GradeRecord> & Pick<GradeRecord, 'id'>;
        savedGrades.current = mergeUpdatedRow(savedGrades.current, updated);
        setGrades((current) => mergeUpdatedRow(current, updated));
        const refreshed = await getStudentAcademicOutcome(Number(selectedStudentId));
        if (isCurrent() && refreshed.data) setAcademicOutcome(refreshed.data);
      });
    } catch {
      if (!isCurrent()) return;
      setMessage({ text: 'فشل حفظ الدرجة، يرجى المحاولة مرة أخرى', type: 'error' });
      setTimeout(() => setMessage(null), 3000);
    }
  }

  async function saveManualDecisionPoints() {
    const policy = academicOutcome?.policy;
    if (schoolId == null || !selectedStudentId || !policy?.id) return;
    if (!decisionReason.trim()) {
      setMessage({ text: 'سبب توزيع درجات القرار مطلوب', type: 'error' });
      return;
    }
    setDecisionBusy(true);
    const res = await saveStudentDecisionPoints(Number(policy.id), Number(selectedStudentId), {
      school_id: schoolId,
      expected_version: Number(academicOutcome?.decision_set?.version || 0),
      allocations: decisionAllocations,
      reason: decisionReason.trim(),
    });
    setDecisionBusy(false);
    if (res.error) return setMessage({ text: res.error, type: 'error' });
    setAcademicOutcome(res.data || null);
    setDecisionAllocations(res.data?.decision_set?.allocations || {});
    setDecisionReason(res.data?.decision_set?.reason || decisionReason.trim());
    setMessage({ text: 'حُفظ توزيع درجات القرار في سجل غير قابل للحذف', type: 'success' });
  }

  function fieldNameArabic(field: string): string {
    const map: Record<string, string> = {
      ...RAW_GRADE_FIELD_LABELS,
      notes: 'ملاحظات',
    };
    return map[field] || field;
  }

  return (
    <div className="space-y-4">
      {message && (
        <div className={`flex items-center gap-2 p-3 rounded-lg ${message.type === 'success' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
          {message.type === 'success' ? <CheckCircle size={18} /> : <AlertCircle size={18} />}
          <span className="text-sm">{message.text}</span>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[200px]">
          <label className="block text-sm font-medium text-gray-700 mb-1">اختيار الطالب</label>
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <select
              value={selectedStudentId}
              onChange={(e) => { setSelectedStudentId(e.target.value); loadStudentGrades(e.target.value); }}
              className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500 bg-white"
            >
              <option value="">— اختر طالب —</option>
              {students.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.full_name} ({s.student_number})
                </option>
              ))}
            </select>
          </div>
        </div>
        {canInitialize && (
          <button
            onClick={handleInit}
            disabled={initLoading || loading || !gradesLoaded || !gradesVisible || !selectedStudentId}
            className="flex items-center gap-2 px-4 py-2 bg-primary-600 text-white rounded-lg text-sm font-medium hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {initLoading ? <Loader2 size={16} className="animate-spin" /> : <BookOpen size={16} />}
            تهيئة درجات الطالب
          </button>
        )}
      </div>

      {loading && (
        <div className="flex items-center justify-center py-12">
          <Loader2 size={28} className="animate-spin text-primary-600" />
          <span className="mr-2 text-sm text-gray-500">جاري تحميل الدرجات...</span>
        </div>
      )}

      {!loading && selectedStudentId && !gradesVisible && (
        <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
          <p>درجات الطالب مخفية لهذه السنة الدراسية. يبقى الطالب في قوائم الطلاب والطباعة، وتُحفظ درجاته السابقة دون حذف.</p>
          {canInitialize && <Link className="mt-2 inline-block underline" to={`/students/${selectedStudentId}`}>تعديل إظهار الدرجات من ملف الطالب</Link>}
        </div>
      )}

      {!loading && gradesLoaded && gradesVisible && selectedStudentId && grades.length === 0 && (
        <div className="bg-white rounded-xl border border-gray-200 p-8 text-center">
          <BookOpen size={40} className="mx-auto text-gray-300 mb-3" />
          <p className="text-sm text-gray-500">لا توجد درجات لهذا الطالب</p>
          {canInitialize && <p className="text-xs text-gray-400 mt-1">يمكنك تهيئة الدرجات بالنقر على الزر أعلاه</p>}
        </div>
      )}

      {!loading && gradesVisible && grades.length > 0 && (
        <div className="space-y-3">
          {academicOutcome?.outcome && (
            <div className="grid gap-3 rounded-xl border border-blue-200 bg-blue-50 p-4 sm:grid-cols-2 lg:grid-cols-4">
              <div><p className="text-xs text-blue-700">النتيجة الرسمية</p><p className="font-bold text-blue-950">{academicOutcome.labels?.academic_status || '—'}</p></div>
              <div><p className="text-xs text-blue-700">الدخول الوزاري</p><p className="font-bold text-blue-950">{academicOutcome.labels?.ministerial_eligibility || '—'}</p></div>
              <div><p className="text-xs text-blue-700">مواد الإكمال بعد القرار</p><p className="font-bold text-blue-950">{toArabicDigits(String(academicOutcome.outcome.adjusted_failed_subjects ?? 0))}</p></div>
              <div><p className="text-xs text-blue-700">درجات القرار المستخدمة</p><p className="font-bold text-blue-950">{toArabicDigits(String(academicOutcome.outcome.decision_points_used ?? 0))}</p></div>
              <p className="text-xs text-blue-800 sm:col-span-2 lg:col-span-4">السياسة: الإصدار {toArabicDigits(String(academicOutcome.policy?.version || 1))} — {academicOutcome.outcome.ministerial_reason}</p>
            </div>
          )}
          {canManagePolicies && academicOutcome?.policy?.decision_allocation_mode === 'manual' && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <h3 className="font-bold text-amber-950">التوزيع اليدوي لدرجات القرار</h3>
              <p className="mt-1 text-xs text-amber-800">الرصيد الكلي {toArabicDigits(String(academicOutcome.outcome.decision_points_available || 0))}. أدخل النقاط للمواد الراسبة فقط؛ السياسة تتحقق من الرصيد ومن أثر القرار.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {(academicOutcome.outcome.subjects || []).filter((subject: any) => Number(subject.deficit_to_pass || 0) > 0).map((subject: any) => (
                  <label key={subject.subject_id} className="rounded-lg border border-amber-200 bg-white p-3 text-sm">
                    <span className="font-medium">{subject.subject_name}</span>
                    <span className="mr-2 text-xs text-gray-500">الدرجة {toArabicDigits(String(subject.source_grade))}، يحتاج {toArabicDigits(String(subject.deficit_to_pass))}</span>
                    <input type="number" min="0" max={subject.deficit_to_pass} step="0.01" value={decisionAllocations[subject.subject_id] || 0} onChange={event => setDecisionAllocations(current => ({ ...current, [subject.subject_id]: Number(event.target.value) }))} className="mt-2 w-full rounded-lg border px-3 py-2 text-center" />
                  </label>
                ))}
              </div>
              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                <input value={decisionReason} onChange={event => setDecisionReason(event.target.value)} maxLength={500} placeholder="سبب القرار / رقم الكتاب" className="flex-1 rounded-lg border px-3 py-2 text-sm" />
                <button type="button" onClick={saveManualDecisionPoints} disabled={decisionBusy || !decisionReason.trim()} className="rounded-lg bg-amber-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{decisionBusy ? 'جاري الحفظ...' : 'حفظ القرار'}</button>
              </div>
              {academicOutcome.decision_set && <p className="mt-2 text-xs text-amber-700">نسخة القرار الحالية: {toArabicDigits(String(academicOutcome.decision_set.version))} — يبقى كل إصدار سابق محفوظًا.</p>}
            </div>
          )}
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-200 bg-gray-50 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-gray-900">درجات الطالب: {studentName}</h3>
              {settings && (
                <p className="text-xs text-gray-500 mt-0.5">
                  الدرجة العظمى: {toArabicDigits(String(settings.max_grade))} | درجة النجاح: {toArabicDigits(String(settings.passing_grade))} | درجة الإعفاء الفردي: {toArabicDigits(String(settings.exemption_grade))}
                  {settings.general_exemption_average_grade !== undefined && (
                    <> | الإعفاء العام: متوسط ≥ {toArabicDigits(String(settings.general_exemption_average_grade))}، أدنى ≥ {toArabicDigits(String(settings.general_exemption_min_subject_grade))}</>
                  )}
                </p>
              )}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 text-gray-600 text-xs">
                  <th className="px-3 py-2 text-right font-medium border-b border-gray-200">المادة</th>
                  {inputColumns.map((column) => (
                    <th key={column.key} className="px-2 py-2 text-center font-medium border-b border-gray-200 min-w-24">
                      {column.label}{!column.editable && <span className="block text-[9px] text-gray-400">محسوب</span>}
                    </th>
                  ))}
                  <th className="px-2 py-2 text-center font-medium border-b border-gray-200 min-w-20">السعي السنوي</th>
                  <th className="px-2 py-2 text-center font-medium border-b border-gray-200 min-w-20">الدرجة النهائية</th>
                  <th className="px-2 py-2 text-center font-medium border-b border-gray-200 min-w-20">الدرجة الفعّالة</th>
                  <th className="px-2 py-2 text-center font-medium border-b border-gray-200 min-w-20">الحالة</th>
                  <th className="px-2 py-2 text-center font-medium border-b border-gray-200 min-w-24">ملاحظات</th>
                </tr>
              </thead>
              <tbody>
                {grades.map((g) => (
                  <tr key={g.id} className="hover:bg-gray-50 transition-colors">
                    <td className="px-3 py-2 border-b border-gray-100 font-medium text-gray-900">{g.subject_name}</td>
                    {inputColumns.map((column) => (
                      <td key={column.key} className={`px-1 py-1 border-b border-gray-100 ${column.editable ? '' : 'text-center text-gray-600 font-medium bg-gray-50/50'}`}>
                        {column.editable && canEdit ? (
                          <input
                            type="text"
                            inputMode="numeric"
                            defaultValue={displayNum(g[column.key])}
                            onBlur={(e) => {
                              const field = column.key as RawGradeField;
                              const input = e.target;
                              const typed = input.value;
                              if (typed.trim() === displayNum(g[field])) return;
                              // Whatever the outcome, the box must end up showing the stored grade.
                              void handleSaveGrade(g, field, typed).then(() => {
                                if (input.value === typed) input.value = displayNum(savedGrades.current.find(row => row.id === g.id)?.[field]);
                              });
                            }}
                            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                            className="w-full px-1.5 py-1 text-center text-sm border border-gray-200 rounded focus:ring-1 focus:ring-primary-500 focus:border-primary-500"
                            placeholder="—"
                          />
                        ) : displayNum(g[column.key])}
                      </td>
                    ))}
                    <td className="px-1 py-1 border-b border-gray-100 text-center text-gray-700 font-semibold bg-amber-50/30">{displayNum(g.annual_effort)}</td>
                    <td className="px-1 py-1 border-b border-gray-100 text-center text-gray-700 font-semibold bg-amber-50/30">{displayNum(g.final_grade)}</td>
                    <td className="px-1 py-1 border-b border-gray-100 text-center text-gray-700 font-semibold bg-rose-50/30">{displayNum(g.effective_grade ?? g.final_grade)}</td>
                    <td className="px-2 py-2 border-b border-gray-100 text-center">{statusBadge(displayGradeStatus(g.result_status, g.exemption_status))}</td>
                    <td className="px-1 py-1 border-b border-gray-100">
                      {canEdit ? (
                        <input
                          type="text"
                          defaultValue={g.notes || ''}
                          onBlur={(e) => {
                            const val = e.target.value.trim();
                            if (val !== (g.notes || '')) void handleSaveGrade(g, 'notes', val);
                          }}
                          className="w-full px-1.5 py-1 text-center text-sm border border-gray-200 rounded focus:ring-1 focus:ring-primary-500 focus:border-primary-500"
                          placeholder="—"
                        />
                      ) : (g.notes || '—')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-3 bg-gray-50 border-t border-gray-200 text-xs text-gray-500 space-y-1">
            <p>{gradeSchemeSummary(settings)}</p>
            <p>لا تُحسب النتائج حتى تكتمل جميع مكونات النظام المفعّلة. الحقول الرمادية تُحسب تلقائيًا.</p>
          </div>
        </div>
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════
   Tab 2: إدخال درجات شعبة
   ═══════════════════════════════════════ */
function SectionGradesTab({ schoolId, canInitialize, userRole }: { schoolId: number | null; canInitialize: boolean; userRole?: RoleKey }) {
  const captureSchoolRequest = useSchoolRequestGuard(schoolId);
  const isTeacher = userRole === 'teacher';
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [sections, setSections] = useState<SectionRecord[]>([]);
  const [subjects, setSubjects] = useState<SubjectRecord[]>([]);
  const [teacherScopeAssignments, setTeacherScopeAssignments] = useState<TeacherGradeScopeAssignment[]>([]);
  const [selectedClassId, setSelectedClassId] = useState('');
  const [selectedSectionId, setSelectedSectionId] = useState('');
  const [selectedSubjectId, setSelectedSubjectId] = useState('');
  const [grades, setGrades] = useState<GradeRecord[]>([]);
  const [settings, setSettings] = useState<GradeSettings | null>(null);
  const [fieldToEdit, setFieldToEdit] = useState<string>('');
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(false);
  const [initLoading, setInitLoading] = useState(false);
  const [saveLoading, setSaveLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);

  const clearedCount = Object.values(edits).filter(value => value.trim() === '').length;
  const editableFields = useMemo(() => settings ? gradeInputColumns(settings).filter(column => column.editable) : [], [settings]);
  function mayDiscardEdits(): boolean {
    return Object.keys(edits).length === 0 || window.confirm('توجد درجات معدلة لم تُحفظ. هل تريد تجاهلها؟');
  }
  const availableClasses = useMemo(
    () => isTeacher ? teacherGradeClassOptions(teacherScopeAssignments) : classes,
    [classes, isTeacher, teacherScopeAssignments],
  );
  const availableSections = useMemo(
    () => isTeacher
      ? teacherGradeSectionOptions(teacherScopeAssignments, selectedClassId)
      : sections,
    [isTeacher, sections, selectedClassId, teacherScopeAssignments],
  );
  const availableSubjects = useMemo(() => {
    if (!selectedClassId || !selectedSectionId) return [];
    if (isTeacher) return teacherGradeSubjectOptions(teacherScopeAssignments, selectedClassId, selectedSectionId);
    return subjects.filter((subject) => (
      (subject.class_id == null || String(subject.class_id) === selectedClassId)
      && (subject.section_id == null || String(subject.section_id) === selectedSectionId)
    ));
  }, [isTeacher, selectedClassId, selectedSectionId, subjects, teacherScopeAssignments]);

  useEffect(() => {
    setClasses([]);
    setSections([]);
    setSubjects([]);
    setTeacherScopeAssignments([]);
    setSelectedClassId('');
    setSelectedSectionId('');
    setSelectedSubjectId('');
    setGrades([]);
    setSettings(null);
    setFieldToEdit('');
    setEdits({});
    setLoading(false);
    setInitLoading(false);
    setSaveLoading(false);
    setMessage(null);
    setShowConfirm(false);
    if (isTeacher) void loadTeacherScope();
    else {
      void loadClasses();
      void loadSubjects();
    }
    void loadSettings();
  }, [schoolId, isTeacher]);
  useEffect(() => {
    if (!editableFields.some(field => field.key === fieldToEdit)) {
      setFieldToEdit(editableFields[0]?.key || '');
      setEdits({});
      setShowConfirm(false);
    }
  }, [editableFields, fieldToEdit]);
  useEffect(() => {
    setSelectedSectionId('');
    setSelectedSubjectId('');
    setGrades([]);
    if (isTeacher) return;
    if (selectedClassId) void loadSections(selectedClassId);
    else setSections([]);
  }, [selectedClassId, isTeacher]);

  async function loadTeacherScope() {
    if (schoolId == null) { setTeacherScopeAssignments([]); return; }
    const isCurrent = captureSchoolRequest();
    const res = await getStudentSubjects(schoolId, null, null, null, null, true);
    if (!isCurrent()) return;
    setTeacherScopeAssignments((res.data || []) as TeacherGradeScopeAssignment[]);
  }

  async function loadClasses() {
    if (schoolId == null) { setClasses([]); return; }
    const isCurrent = captureSchoolRequest();
    const res = await getClasses(schoolId);
    if (!isCurrent()) return;
    if (res.data) setClasses(res.data as ClassRecord[]);
  }
  async function loadSections(classId: string) {
    if (schoolId == null) { setSections([]); return; }
    const isCurrent = captureSchoolRequest();
    const res = await getSections(schoolId, Number(classId));
    if (!isCurrent()) return;
    if (res.data) setSections(res.data as SectionRecord[]);
  }
  async function loadSubjects() {
    if (schoolId == null) { setSubjects([]); return; }
    const isCurrent = captureSchoolRequest();
    const res = await getSubjects(schoolId, null, null);
    if (!isCurrent()) return;
    if (res.data) setSubjects(res.data as SubjectRecord[]);
  }
  async function loadSettings() {
    if (schoolId == null) { setSettings(null); return; }
    const isCurrent = captureSchoolRequest();
    const res = await getGradeSettings(schoolId);
    if (!isCurrent()) return;
    const data = Array.isArray(res.data) ? res.data[0] : res.data;
    setSettings(data ? data as GradeSettings : null);
  }

  async function loadGrades(force = false) {
    if (schoolId == null || !selectedSectionId || !selectedSubjectId) return;
    if (!force && !mayDiscardEdits()) return;
    const isCurrent = captureSchoolRequest();
    setLoading(true);
    const res = await getGrades({
      school_id: schoolId,
      section_id: Number(selectedSectionId),
      subject_id: Number(selectedSubjectId),
      is_active: true,
    });
    if (!isCurrent()) return;
    setGrades((res.data || []) as GradeRecord[]);
    setEdits({});
    setLoading(false);
  }

  async function handleInit() {
    if (!mayDiscardEdits()) return;
    if (!selectedSectionId || !selectedSubjectId) {
      setMessage({ text: 'يرجى اختيار الشعبة والمادة', type: 'error' });
      setTimeout(() => setMessage(null), 3000);
      return;
    }
    if (schoolId == null) return;
    const isCurrent = captureSchoolRequest();
    setInitLoading(true);
    const res = await initializeSectionGrades({
      school_id: schoolId,
      section_id: Number(selectedSectionId),
      subject_ids: [Number(selectedSubjectId)],
    });
    if (!isCurrent()) return;
    setInitLoading(false);
    if (res.error) {
      setMessage({ text: res.error, type: 'error' });
    } else {
      setMessage({ text: `تمت تهيئة درجات الشعبة بنجاح (إنشاء ${toArabicDigits(String(res.data?.created || 0))})`, type: 'success' });
      await loadGrades(true);
    }
    setTimeout(() => setMessage(null), 4000);
  }

  function handleBulkSave() {
    if (!fieldToEdit) {
      setMessage({ text: 'لا توجد حقول درجات مفعّلة للإدخال', type: 'error' });
      return;
    }
    const entries = Object.entries(edits)
      .map(([gradeId, value]) => ({
        grade_id: Number(gradeId),
        revision: grades.find(grade => grade.id === Number(gradeId))?.revision,
        [fieldToEdit]: value,
      }));
    if (entries.length === 0) {
      setMessage({ text: 'لا توجد تغييرات للحفظ', type: 'error' });
      setTimeout(() => setMessage(null), 3000);
      return;
    }
    setShowConfirm(true);
  }

  async function confirmBulkSave() {
    setShowConfirm(false);
    if (schoolId == null) return;
    const isCurrent = captureSchoolRequest();
    setSaveLoading(true);
    const entries = Object.entries(edits)
      .map(([gradeId, value]) => ({
        grade_id: Number(gradeId),
        revision: grades.find(grade => grade.id === Number(gradeId))?.revision,
        [fieldToEdit]: value,
      }));
    const res = await bulkUpdateGrades(entries, schoolId);
    if (!isCurrent()) return;
    setSaveLoading(false);
    if (res.error) {
      setMessage({ text: res.error, type: 'error' });
    } else {
      setMessage({ text: `تم حفظ ${toArabicDigits(String(res.data?.updated || 0))} درجة بنجاح`, type: 'success' });
      setEdits({});
      await loadGrades(true);
    }
    setTimeout(() => setMessage(null), 4000);
  }

  return (
    <div className="space-y-4">
      {message && (
        <div className={`flex items-center gap-2 p-3 rounded-lg ${message.type === 'success' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
          {message.type === 'success' ? <CheckCircle size={18} /> : <AlertCircle size={18} />}
          <span className="text-sm">{message.text}</span>
        </div>
      )}

      {showConfirm && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center">
          <div className="bg-white rounded-xl p-6 max-w-md w-full mx-4 shadow-lg">
            <h3 className="text-lg font-bold text-gray-900 mb-2">تأكيد الحفظ</h3>
            <p className="text-sm text-gray-600 mb-4">
              هل أنت متأكد من حفظ التغييرات على {toArabicDigits(String(Object.keys(edits).length))} طالب؟
              {clearedCount > 0 && <span className="mt-2 block font-semibold text-red-700">سيتم مسح درجة {toArabicDigits(String(clearedCount))} طالب.</span>}
            </p>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setShowConfirm(false)} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">إلغاء</button>
              <button onClick={confirmBulkSave} className="px-4 py-2 text-sm bg-primary-600 text-white rounded-lg hover:bg-primary-700">تأكيد الحفظ</button>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="w-40">
          <label className="block text-xs font-medium text-gray-700 mb-1">الصف</label>
          <select value={selectedClassId} onChange={(e) => { if (mayDiscardEdits()) { setSelectedClassId(e.target.value); setEdits({}); } }} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white">
            <option value="">— اختر —</option>
            {availableClasses.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
          </select>
        </div>
        <div className="w-40">
          <label className="block text-xs font-medium text-gray-700 mb-1">الشعبة</label>
          <select value={selectedSectionId} onChange={(e) => { if (mayDiscardEdits()) { setSelectedSectionId(e.target.value); setSelectedSubjectId(''); setGrades([]); setEdits({}); } }} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white" disabled={!selectedClassId}>
            <option value="">— اختر —</option>
            {availableSections.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
          </select>
        </div>
        <div className="w-56">
          <label className="block text-xs font-medium text-gray-700 mb-1">المادة</label>
          <select value={selectedSubjectId} onChange={(e) => { if (mayDiscardEdits()) { setSelectedSubjectId(e.target.value); setGrades([]); setEdits({}); } }} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white" disabled={!selectedSectionId}>
            <option value="">— اختر —</option>
            {availableSubjects.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
          </select>
        </div>
        <div className="w-40">
          <label className="block text-xs font-medium text-gray-700 mb-1">الحقل</label>
          <select value={fieldToEdit} onChange={(e) => { if (mayDiscardEdits()) { setFieldToEdit(e.target.value); setEdits({}); } }} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white" disabled={!editableFields.length}>
            {!editableFields.length && <option value="">لا توجد حقول مفعّلة</option>}
            {editableFields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
        </div>
        <button onClick={() => void loadGrades()} disabled={!selectedSectionId || !selectedSubjectId} className="px-4 py-2 bg-gray-100 text-gray-700 rounded-lg text-sm hover:bg-gray-200 disabled:opacity-50">
          عرض الدرجات
        </button>
        {canInitialize && (
          <button onClick={handleInit} disabled={initLoading || !selectedSectionId || !selectedSubjectId} className="flex items-center gap-2 px-4 py-2 bg-primary-600 text-white rounded-lg text-sm font-medium hover:bg-primary-700 disabled:opacity-50">
            {initLoading ? <Loader2 size={16} className="animate-spin" /> : <BookOpen size={16} />}
            تهيئة
          </button>
        )}
      </div>

      {grades.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm text-gray-600">{toArabicDigits(String(grades.length))} طالب</p>
            <button onClick={handleBulkSave} disabled={saveLoading || !fieldToEdit || Object.keys(edits).length === 0} className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700 disabled:opacity-50">
              {saveLoading ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
              حفظ الجميع
            </button>
          </div>
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 text-gray-600 text-xs">
                    <th className="px-3 py-2 text-right font-medium border-b border-gray-200">الطالب</th>
                    <th className="px-2 py-2 text-center font-medium border-b border-gray-200 w-32">{editableFields.find((f) => f.key === fieldToEdit)?.label}</th>
                    <th className="px-2 py-2 text-center font-medium border-b border-gray-200 w-24">السعي السنوي</th>
                    <th className="px-2 py-2 text-center font-medium border-b border-gray-200 w-24">الحالة</th>
                  </tr>
                </thead>
                <tbody>
                  {grades.map((g) => (
                    <tr key={g.id} className="hover:bg-gray-50 transition-colors">
                      <td className="px-3 py-2 border-b border-gray-100 font-medium text-gray-900">{g.student_id ? <Link to={`/students/${g.student_id}`} className="text-blue-700 hover:underline">{g.student_name}</Link> : g.student_name}</td>
                      <td className="px-1 py-1 border-b border-gray-100">
                        <input
                          type="text"
                          inputMode="numeric"
                          value={edits[g.id] ?? displayNum((g as any)[fieldToEdit])}
                          onChange={(e) => setEdits((prev) => {
                            const next = { ...prev };
                            if (e.target.value.trim() === displayNum((g as any)[fieldToEdit])) delete next[g.id];
                            else next[g.id] = e.target.value;
                            return next;
                          })}
                          className="w-full px-1.5 py-1 text-center text-sm border border-gray-200 rounded focus:ring-1 focus:ring-primary-500 focus:border-primary-500"
                          placeholder="—"
                        />
                      </td>
                      <td className="px-2 py-2 border-b border-gray-100 text-center text-gray-600 font-medium bg-gray-50/50">{displayNum(g.annual_effort)}</td>
                      <td className="px-2 py-2 border-b border-gray-100 text-center">
                        {statusBadge(displayGradeStatus(g.result_status, g.exemption_status))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {loading && (
        <div className="flex items-center justify-center py-12">
          <Loader2 size={28} className="animate-spin text-primary-600" />
          <span className="mr-2 text-sm text-gray-500">جاري التحميل...</span>
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════
   Tab 3: إعدادات الدرجات
   ═══════════════════════════════════════ */
function SettingsTab({ schoolId }: { schoolId: number | null }) {
  const captureSchoolRequest = useSchoolRequestGuard(schoolId);
  const { user } = useAuth();
  const canEdit = hasRole(user?.role_key, SCHOOL_MANAGEMENT_ROLES);
  const [settings, setSettings] = useState<GradeSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const [form, setForm] = useState(DEFAULT_GRADE_SETTINGS_FORM);

  useEffect(() => {
    setSettings(null);
    setForm(DEFAULT_GRADE_SETTINGS_FORM);
    setMessage(null);
    setLoading(false);
    setSaving(false);
    void loadSettings();
  }, [schoolId]);

  async function loadSettings() {
    if (schoolId == null) { setLoading(false); return; }
    const isCurrent = captureSchoolRequest();
    setLoading(true);
    const res = await getGradeSettings(schoolId);
    if (!isCurrent()) return;
    setLoading(false);
    if (res.error) {
      setMessage({ text: res.error, type: 'error' });
      setSettings(null);
      return;
    }
    const data = Array.isArray(res.data) ? res.data[0] : res.data;
    if (data) {
      const scheme = normalizeGradeSchemeSettings(data);
      setSettings({ ...data, ...scheme } as GradeSettings);
      setForm({
        max_grade: String(data.max_grade ?? 100),
        passing_grade: String(data.passing_grade ?? 50),
        exemption_grade: String(data.exemption_grade ?? 90),
        general_exemption_average_grade: String(data.general_exemption_average_grade ?? 85),
        general_exemption_min_subject_grade: String(data.general_exemption_min_subject_grade ?? 75),
        ...scheme,
      });
    } else {
      setSettings(null);
    }
  }

  async function handleSave() {
    if (schoolId == null) { setMessage({ text: 'يجب اختيار المدرسة المستهدفة أولاً', type: 'error' }); return; }
    const maxGrade = Number(form.max_grade);
    const passingGrade = Number(form.passing_grade);
    const exemptionGrade = Number(form.exemption_grade);
    const generalAvg = Number(form.general_exemption_average_grade);
    const generalMin = Number(form.general_exemption_min_subject_grade);

    if ([maxGrade, passingGrade, exemptionGrade, generalAvg, generalMin].some((n) => isNaN(n))) {
      setMessage({ text: 'جميع القيم يجب أن تكون أرقامًا صالحة', type: 'error' });
      return;
    }
    if (maxGrade <= 0) { setMessage({ text: 'الدرجة العظمى يجب أن تكون أكبر من ٠', type: 'error' }); return; }
    if (passingGrade < 0 || passingGrade > maxGrade) { setMessage({ text: 'درجة النجاح يجب أن تكون بين ٠ والدرجة العظمى', type: 'error' }); return; }
    if (exemptionGrade < passingGrade) { setMessage({ text: 'درجة الإعفاء يجب أن تكون ≥ درجة النجاح', type: 'error' }); return; }
    if (exemptionGrade > maxGrade) { setMessage({ text: 'درجة الإعفاء يجب أن تكون ≤ الدرجة العظمى', type: 'error' }); return; }
    if (generalAvg < passingGrade) { setMessage({ text: 'متوسط الإعفاء العام يجب أن يكون ≥ درجة النجاح', type: 'error' }); return; }
    if (generalAvg > maxGrade) { setMessage({ text: 'متوسط الإعفاء العام يجب أن يكون ≤ الدرجة العظمى', type: 'error' }); return; }
    if (generalMin < passingGrade) { setMessage({ text: 'أدنى درجة للإعفاء العام يجب أن تكون ≥ درجة النجاح', type: 'error' }); return; }
    if (generalMin > generalAvg) { setMessage({ text: 'أدنى درجة للإعفاء العام يجب أن تكون ≤ متوسط الإعفاء العام', type: 'error' }); return; }
    const schemeError = validateGradeSchemeSettings(form);
    if (schemeError) { setMessage({ text: schemeError, type: 'error' }); return; }

    setSaving(true);
    const isCurrent = captureSchoolRequest();
    const payload: Record<string, any> = {
      max_grade: maxGrade,
      passing_grade: passingGrade,
      exemption_grade: exemptionGrade,
      general_exemption_average_grade: generalAvg,
      general_exemption_min_subject_grade: generalMin,
      first_term_input_mode: form.first_term_input_mode,
      second_term_input_mode: form.second_term_input_mode,
      mid_year_exam_enabled: form.mid_year_exam_enabled,
      final_exam_enabled: form.final_exam_enabled,
      completion_exam_enabled: form.completion_exam_enabled,
    };
    const res = await updateGradeSettings(payload, schoolId);
    if (!isCurrent()) return;
    setSaving(false);
    if (res.error) {
      setMessage({ text: res.error, type: 'error' });
    } else {
      const apiMessage = (res.data as any)?.message || 'تم حفظ إعدادات الدرجات بنجاح';
      setMessage({ text: apiMessage, type: 'success' });
      const data = Array.isArray(res.data) ? res.data[0] : res.data;
      if (data) setSettings({ ...data, ...normalizeGradeSchemeSettings(data) } as GradeSettings);
    }
    setTimeout(() => setMessage(null), 4000);
  }

  return (
    <div className="space-y-4">
      {message && (
        <div className={`flex items-center gap-2 p-3 rounded-lg ${message.type === 'success' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
          {message.type === 'success' ? <CheckCircle size={18} /> : <AlertCircle size={18} />}
          <span className="text-sm">{message.text}</span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 size={28} className="animate-spin text-primary-600" />
          <span className="mr-2 text-sm text-gray-500">جاري التحميل...</span>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-6 max-w-2xl">
          <div>
            <h3 className="text-lg font-bold text-gray-900 mb-1">إعدادات الدرجات</h3>
            <p className="text-sm text-gray-500">تُستخدم هذه القيم لحساب النتائج والإعفاءات</p>
          </div>

          <div className="rounded-lg border border-primary-100 bg-primary-50/40 p-4 space-y-4">
            <div>
              <h4 className="text-sm font-bold text-gray-900">نظام إدخال الدرجات</h4>
              <p className="text-xs text-gray-500 mt-1">اختر المكونات التي تعتمدها المدرسة. لا تُحتسب المكونات المعطّلة.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {(['first_term_input_mode', 'second_term_input_mode'] as const).map((key, index) => (
                <div key={key}>
                  <label className="block text-sm font-medium text-gray-700 mb-1">إدخال الفصل {index === 0 ? 'الأول' : 'الثاني'}</label>
                  <select
                    value={form[key]}
                    disabled={!canEdit}
                    onChange={(event) => setForm(current => ({ ...current, [key]: event.target.value as GradeTermInputMode }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white disabled:bg-gray-100"
                  >
                    <option value="monthly">شهري: الشهر {index === 0 ? 'الأول + الشهر الثاني' : 'الثالث + الشهر الرابع'}</option>
                    <option value="direct">درجة فصل مباشرة</option>
                    <option value="disabled">غير مستخدم</option>
                  </select>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {([
                ['mid_year_exam_enabled', 'امتحان نصف السنة'],
                ['final_exam_enabled', 'امتحان نهاية السنة'],
                ['completion_exam_enabled', 'امتحان الإكمال'],
              ] as const).map(([key, label]) => (
                <label key={key} className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={form[key] === 1}
                    disabled={!canEdit}
                    onChange={(event) => setForm(current => ({ ...current, [key]: event.target.checked ? 1 : 0 }))}
                    className="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
                  />
                  {label}
                </label>
              ))}
            </div>
            <p className="text-xs text-primary-800 leading-6"><strong>الملخص:</strong> {gradeSchemeSummary(form)}</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">الدرجة العظمى</label>
              <input type="number" value={form.max_grade} disabled={!canEdit} onChange={(e) => setForm((f) => ({ ...f, max_grade: e.target.value }))} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500 disabled:bg-gray-100 disabled:text-gray-500" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">درجة النجاح</label>
              <input type="number" value={form.passing_grade} disabled={!canEdit} onChange={(e) => setForm((f) => ({ ...f, passing_grade: e.target.value }))} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500 disabled:bg-gray-100 disabled:text-gray-500" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">درجة الإعفاء الفردي (المادة)</label>
              <input type="number" value={form.exemption_grade} disabled={!canEdit} onChange={(e) => setForm((f) => ({ ...f, exemption_grade: e.target.value }))} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500 disabled:bg-gray-100 disabled:text-gray-500" />
              <p className="text-xs text-gray-500 mt-1">إذا كان السعي السنوي ≥ هذه القيمة ⇒ معفى فرديًا</p>
            </div>
            <div />
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">متوسط الإعفاء العام</label>
              <input type="number" value={form.general_exemption_average_grade} disabled={!canEdit} onChange={(e) => setForm((f) => ({ ...f, general_exemption_average_grade: e.target.value }))} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500 disabled:bg-gray-100 disabled:text-gray-500" />
              <p className="text-xs text-gray-500 mt-1">متوسط السعي السنوي لجميع المواد يجب أن يكون ≥ هذه القيمة</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">أدنى درجة للإعفاء العام (لكل مادة)</label>
              <input type="number" value={form.general_exemption_min_subject_grade} disabled={!canEdit} onChange={(e) => setForm((f) => ({ ...f, general_exemption_min_subject_grade: e.target.value }))} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500 disabled:bg-gray-100 disabled:text-gray-500" />
              <p className="text-xs text-gray-500 mt-1">أدنى سعي سنوي بين جميع المواد يجب أن يكون ≥ هذه القيمة</p>
            </div>
          </div>

          <div className="flex flex-col gap-3 pt-2">
            {!canEdit && (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 text-sm">
                <AlertCircle size={16} />
                <span>ليس لديك صلاحية تعديل الإعدادات. يمكنك فقط الاطلاع على القيم.</span>
              </div>
            )}
            {canEdit && schoolId != null && (
              <button onClick={handleSave} disabled={saving} className="flex items-center gap-2 px-5 py-2 bg-primary-600 text-white rounded-lg text-sm font-medium hover:bg-primary-700 disabled:opacity-50 w-fit">
                {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                حفظ الإعدادات
              </button>
            )}
          </div>

          {settings && (
            <div className="bg-gray-50 rounded-lg p-4 text-xs text-gray-600 space-y-1">
              <p><strong>الحالي:</strong> الدرجة العظمى = {toArabicDigits(String(settings.max_grade))} | النجاح = {toArabicDigits(String(settings.passing_grade))} | الإعفاء الفردي = {toArabicDigits(String(settings.exemption_grade))}</p>
              <p>الإعفاء العام: متوسط ≥ {toArabicDigits(String(settings.general_exemption_average_grade))} | أدنى مادة ≥ {toArabicDigits(String(settings.general_exemption_min_subject_grade))}</p>
              <p>{gradeSchemeSummary(settings)}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════
   Tab 4: سجل تعديل الدرجات
   ═══════════════════════════════════════ */
function HistoryTab({ schoolId }: { schoolId: number | null }) {
  const captureSchoolRequest = useSchoolRequestGuard(schoolId);
  const requestSequence = useRef(0);
  const [gradesVisible, setGradesVisible] = useState(true);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [grades, setGrades] = useState<GradeRecord[]>([]);
  const [selectedGradeId, setSelectedGradeId] = useState<number | null>(null);
  const [history, setHistory] = useState<AuditRecord[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    requestSequence.current++;
    setGradesVisible(true);
    setStudents([]);
    setSelectedStudentId('');
    setGrades([]);
    setSelectedGradeId(null);
    setHistory([]);
    setLoading(false);
    void loadStudents();
  }, [schoolId]);

  async function loadStudents() {
    if (schoolId == null) { setStudents([]); return; }
    const isCurrent = captureSchoolRequest();
    const res = await getStudents(schoolId, null, null);
    if (!isCurrent()) return;
    if (res.data) setStudents(res.data as StudentRecord[]);
  }

  async function loadGrades(studentId: string) {
    const sequence = ++requestSequence.current;
    setGradesVisible(true);
    setGrades([]);
    setHistory([]);
    setSelectedGradeId(null);
    if (!studentId) { setLoading(false); return; }
    const isCurrent = captureSchoolRequest();
    setLoading(true);
    const res = await getStudentGrades(studentId);
    if (!isCurrent() || sequence !== requestSequence.current) return;
    if (res.data) {
      setGradesVisible(res.data.grades_visible !== false);
      setGrades(res.data.grades_visible === false ? [] : (res.data.grades || []) as GradeRecord[]);
    }
    setLoading(false);
  }

  async function loadHistory(gradeId: number) {
    const sequence = ++requestSequence.current;
    const isCurrent = captureSchoolRequest();
    setLoading(true);
    const res = await getGradeHistory(gradeId);
    if (!isCurrent() || sequence !== requestSequence.current) return;
    if (res.data) setHistory((res.data || []) as AuditRecord[]);
    setLoading(false);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[200px]">
          <label className="block text-sm font-medium text-gray-700 mb-1">اختيار الطالب</label>
          <select
            value={selectedStudentId}
            onChange={(e) => { setSelectedStudentId(e.target.value); setGrades([]); loadGrades(e.target.value); setHistory([]); setSelectedGradeId(null); }}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500 bg-white"
          >
            <option value="">— اختر طالب —</option>
            {students.map((s) => (
              <option key={s.id} value={String(s.id)}>
                {s.full_name} ({s.student_number})
              </option>
            ))}
          </select>
        </div>
      </div>

      {!loading && !gradesVisible && <p role="status" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">درجات الطالب وسجلها مخفيان لهذه السنة الدراسية.</p>}

      {gradesVisible && grades.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {grades.map((g) => (
            <button
              key={g.id}
              onClick={() => { setSelectedGradeId(g.id); setHistory([]); loadHistory(g.id); }}
              className={`text-right p-3 rounded-lg border transition-colors ${selectedGradeId === g.id ? 'border-primary-500 bg-primary-50' : 'border-gray-200 hover:bg-gray-50'}`}
            >
              <p className="font-medium text-sm text-gray-900">{g.subject_name}</p>
              <p className="text-xs text-gray-500 mt-1">السعي السنوي: {displayNum(g.annual_effort)} | الحالة: {displayGradeStatus(g.result_status, g.exemption_status) || '—'}</p>
            </button>
          ))}
        </div>
      )}

      {selectedGradeId && (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-200 bg-gray-50">
            <h3 className="text-sm font-semibold text-gray-900">سجل التعديلات</h3>
          </div>
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 size={24} className="animate-spin text-primary-600" />
            </div>
          ) : history.length === 0 ? (
            <div className="p-8 text-center text-sm text-gray-400">لا توجد تعديلات مسجلة</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 text-gray-600 text-xs">
                    <th className="px-3 py-2 text-right font-medium border-b border-gray-200">الحقل</th>
                    <th className="px-3 py-2 text-center font-medium border-b border-gray-200">القيمة القديمة</th>
                    <th className="px-3 py-2 text-center font-medium border-b border-gray-200">القيمة الجديدة</th>
                    <th className="px-3 py-2 text-center font-medium border-b border-gray-200">المُعدِّل</th>
                    <th className="px-3 py-2 text-center font-medium border-b border-gray-200">التاريخ</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id} className="hover:bg-gray-50">
                      <td className="px-3 py-2 border-b border-gray-100 font-medium text-gray-900">{fieldLabel(h.field_name)}</td>
                      <td className="px-3 py-2 border-b border-gray-100 text-center text-gray-500">{h.old_value ?? '—'}</td>
                      <td className="px-3 py-2 border-b border-gray-100 text-center text-gray-900 font-medium">{h.new_value ?? '—'}</td>
                      <td className="px-3 py-2 border-b border-gray-100 text-center text-gray-600">{h.changed_by_name ?? '—'}</td>
                      <td className="px-3 py-2 border-b border-gray-100 text-center text-gray-500 text-xs">{new Date((Number(h.created_at) || 0) * 1000).toLocaleString('ar-SY')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function fieldLabel(name: string): string {
  const map: Record<string, string> = {
    ...RAW_GRADE_FIELD_LABELS,
    notes: 'ملاحظات',
  };
  return map[name] || name;
}
