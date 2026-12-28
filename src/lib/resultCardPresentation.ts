import {
  normalizeGradeSchemeSettings,
  RAW_GRADE_FIELD_LABELS,
  type GradeSchemeSettingsInput,
  type RawGradeField,
} from './gradeScheme.ts';

export const RESULT_CARD_DISPLAY_SETTING_KEYS = [
  'show_school_logo',
  'show_school_subtitle',
  'show_phone',
  'show_address',
  'show_email_website',
  'show_class_section_in_header',
  'show_student_number',
  'show_exam_number',
  'show_gender',
  'show_exam_round',
  'show_overall_average',
  'show_appreciation',
  'show_subject_status',
  'show_exemption_detail',
  'show_first_term_inputs',
  'show_first_term_average',
  'show_mid_year_exam',
  'show_second_term_inputs',
  'show_second_term_average',
  'show_final_exam',
  'show_annual_effort',
  'show_final_grade',
  'show_effective_grade',
  'show_completion_exam',
  'show_qr_code',
  'show_verification_code_text',
  'show_notes_decisions',
  'show_signatures_block',
  'show_school_stamp_placeholder',
] as const;

export type ResultCardDisplaySettingKey = typeof RESULT_CARD_DISPLAY_SETTING_KEYS[number];

export const RESULT_CARD_GRADE_DETAIL_MODES = [
  'annual',
  'term',
  'monthly',
  'custom',
] as const;

export type ResultCardGradeDetailMode = typeof RESULT_CARD_GRADE_DETAIL_MODES[number];

export type ResultCardDisplaySettings = Record<ResultCardDisplaySettingKey, boolean> & {
  grade_detail_mode: ResultCardGradeDetailMode;
};

export const RESULT_CARD_CUSTOM_TEXT_MAX_LENGTH = 500;

export function validateResultCardCustomText(
  value: unknown,
  label = 'النص المخصص لكارت النتيجة',
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return `${label} يجب أن يكون نصاً`;
  if (value.length > RESULT_CARD_CUSTOM_TEXT_MAX_LENGTH) {
    return `${label} يجب ألا يتجاوز ${RESULT_CARD_CUSTOM_TEXT_MAX_LENGTH} حرف`;
  }
  return null;
}

export const DEFAULT_RESULT_CARD_DISPLAY_SETTINGS: ResultCardDisplaySettings = {
  grade_detail_mode: 'annual',
  show_school_logo: true,
  show_school_subtitle: true,
  show_phone: true,
  show_address: true,
  show_email_website: true,
  show_class_section_in_header: true,
  show_student_number: true,
  show_exam_number: false,
  show_gender: true,
  show_exam_round: true,
  show_overall_average: true,
  show_appreciation: false,
  show_subject_status: true,
  show_exemption_detail: false,
  show_first_term_inputs: true,
  show_first_term_average: false,
  show_mid_year_exam: true,
  show_second_term_inputs: true,
  show_second_term_average: false,
  show_final_exam: true,
  show_annual_effort: true,
  show_final_grade: false,
  show_effective_grade: false,
  show_completion_exam: false,
  show_qr_code: true,
  show_verification_code_text: true,
  show_notes_decisions: true,
  show_signatures_block: true,
  show_school_stamp_placeholder: true,
};

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  if (value === true || value === 1 || value === '1') return true;
  if (value === false || value === 0 || value === '0') return false;
  return fallback;
}

export function validateResultCardDisplaySettings(input: unknown): string | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    return 'إعدادات عرض كارت النتيجة غير صالحة';
  }
  const record = input as Record<string, unknown>;
  if (
    record.grade_detail_mode !== undefined &&
    !RESULT_CARD_GRADE_DETAIL_MODES.includes(record.grade_detail_mode as ResultCardGradeDetailMode)
  ) {
    return 'نمط عرض درجات كارت النتيجة غير صالح';
  }
  for (const key of RESULT_CARD_DISPLAY_SETTING_KEYS) {
    const value = record[key];
    if (
      value !== undefined &&
      value !== true && value !== false &&
      value !== 0 && value !== 1 &&
      value !== '0' && value !== '1'
    ) {
      return `قيمة إعداد العرض ${key} يجب أن تكون منطقية`;
    }
  }
  return null;
}

export function normalizeResultCardDisplaySettings(input: unknown): ResultCardDisplaySettings {
  const record = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {};
  return {
    grade_detail_mode: RESULT_CARD_GRADE_DETAIL_MODES.includes(
      record.grade_detail_mode as ResultCardGradeDetailMode,
    )
      ? record.grade_detail_mode as ResultCardGradeDetailMode
      : DEFAULT_RESULT_CARD_DISPLAY_SETTINGS.grade_detail_mode,
    ...Object.fromEntries(
    RESULT_CARD_DISPLAY_SETTING_KEYS.map((key) => [
      key,
      normalizeBoolean(record[key], DEFAULT_RESULT_CARD_DISPLAY_SETTINGS[key]),
    ]),
    ),
  } as ResultCardDisplaySettings;
}

export function parseResultCardDisplaySettings(value: unknown): ResultCardDisplaySettings {
  if (typeof value !== 'string') return normalizeResultCardDisplaySettings(value);
  try {
    return normalizeResultCardDisplaySettings(JSON.parse(value));
  } catch {
    return { ...DEFAULT_RESULT_CARD_DISPLAY_SETTINGS };
  }
}

export function normalizeResultCardGender(value: unknown): 'ذكر' | 'أنثى' | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'ذكر' || normalized === 'male' || normalized === 'm') return 'ذكر';
  if (normalized === 'أنثى' || normalized === 'female' || normalized === 'f') return 'أنثى';
  return null;
}

export type ResultCardColumnKey =
  | 'subject_name'
  | RawGradeField
  | 'first_term_average'
  | 'second_term_average'
  | 'annual_effort'
  | 'final_grade'
  | 'effective_grade'
  | 'policy_source_grade'
  | 'decision_points'
  | 'adjusted_grade'
  | 'academic_status'
  | 'result_status'
  | 'exemption_detail';

export interface ResultCardColumnDescriptor {
  key: ResultCardColumnKey;
  label: string;
  label_en?: string;
}

export function resultCardHasDecisionPoints(
  subjectsInput: unknown,
  summaryInput?: unknown,
): boolean {
  const summary = summaryInput && typeof summaryInput === 'object' && !Array.isArray(summaryInput)
    ? summaryInput as Record<string, unknown>
    : {};
  if (Number(summary.decision_points_used || 0) > 0) return true;
  if (!Array.isArray(subjectsInput)) return false;
  return subjectsInput.some((subject) => {
    if (!subject || typeof subject !== 'object' || Array.isArray(subject)) return false;
    return Number((subject as Record<string, unknown>).decision_points || 0) > 0;
  });
}

/**
 * A zero-value decision column only duplicates the official grade. Keep the
 * decision pair together and show it when at least one subject used points.
 */
export function omitUnusedResultCardDecisionColumns(
  columns: readonly ResultCardColumnDescriptor[],
  hasDecisionPoints: boolean,
): ResultCardColumnDescriptor[] {
  if (hasDecisionPoints) return [...columns];
  return columns.filter(column =>
    column.key !== 'decision_points' && column.key !== 'adjusted_grade'
  );
}

export const RESULT_CARD_NUMERIC_COLUMN_KEYS = [
  'first_term_grade',
  'first_month',
  'second_month',
  'first_term_average',
  'mid_year_exam',
  'second_term_grade',
  'third_month',
  'fourth_month',
  'second_term_average',
  'annual_effort',
  'final_exam',
  'completion_exam',
  'final_grade',
  'effective_grade',
] as const satisfies readonly ResultCardColumnKey[];

export type ResultCardNumericColumnKey = typeof RESULT_CARD_NUMERIC_COLUMN_KEYS[number];
export type ResultCardColumnAverages = Partial<Record<ResultCardNumericColumnKey, number | null>>;

const RESULT_CARD_NUMERIC_COLUMN_KEY_SET = new Set<ResultCardColumnKey>(
  RESULT_CARD_NUMERIC_COLUMN_KEYS,
);

export function isResultCardNumericColumnKey(
  key: ResultCardColumnKey,
): key is ResultCardNumericColumnKey {
  return RESULT_CARD_NUMERIC_COLUMN_KEY_SET.has(key);
}

const RESULT_CARD_DERIVED_COLUMN_LABELS: Record<Exclude<ResultCardColumnKey, RawGradeField>, string> = {
  subject_name: 'المادة',
  first_term_average: 'سعي الفصل الأول',
  second_term_average: 'سعي الفصل الثاني',
  annual_effort: 'السعي السنوي',
  final_grade: 'الدرجة النهائية',
  effective_grade: 'الدرجة الفعّالة',
  policy_source_grade: 'الدرجة المعتمدة',
  decision_points: 'درجات القرار',
  adjusted_grade: 'بعد القرار',
  academic_status: 'الحالة',
  result_status: 'الحالة',
  exemption_detail: 'الإعفاء',
};

export const RESULT_CARD_COLUMN_ENGLISH_LABELS: Record<ResultCardColumnKey, string> = {
  subject_name: 'Subject',
  first_term_grade: 'First term',
  first_month: 'Month 1',
  second_month: 'Month 2',
  first_term_average: 'Term 1 effort',
  mid_year_exam: 'Mid-year',
  second_term_grade: 'Second term',
  third_month: 'Month 3',
  fourth_month: 'Month 4',
  second_term_average: 'Term 2 effort',
  annual_effort: 'Annual effort',
  final_exam: 'Final exam',
  completion_exam: 'Supplementary',
  final_grade: 'Final grade',
  effective_grade: 'Effective grade',
  policy_source_grade: 'Policy grade',
  decision_points: 'Decision points',
  adjusted_grade: 'Adjusted grade',
  academic_status: 'Status',
  result_status: 'Status',
  exemption_detail: 'Exemption',
};

function descriptor(key: ResultCardColumnKey): ResultCardColumnDescriptor {
  const label = key in RAW_GRADE_FIELD_LABELS
    ? RAW_GRADE_FIELD_LABELS[key as RawGradeField]
    : RESULT_CARD_DERIVED_COLUMN_LABELS[key as Exclude<ResultCardColumnKey, RawGradeField>];
  return { key, label, label_en: RESULT_CARD_COLUMN_ENGLISH_LABELS[key] };
}

export const LEGACY_RESULT_CARD_COLUMNS: readonly ResultCardColumnDescriptor[] = [
  { key: 'subject_name', label: 'المادة' },
  { key: 'annual_effort', label: 'السعي السنوي' },
  { key: 'final_exam', label: 'النهائي' },
  { key: 'effective_grade', label: 'الدرجة الفعّالة' },
  { key: 'result_status', label: 'الحالة' },
  { key: 'exemption_detail', label: 'الإعفاء' },
];

/**
 * Official cards default to a compact decision-focused table. A school can
 * opt into term, monthly or custom detail without changing the underlying
 * marks or policy outcome. Issued snapshots freeze the resulting columns.
 */
export function buildOfficialResultCardColumns(
  schemeInput: GradeSchemeSettingsInput,
  displayInput: unknown,
  policyKind: 'terminal' | 'non_terminal' | null,
): ResultCardColumnDescriptor[] {
  if (!policyKind) return buildResultCardColumns(schemeInput, displayInput);
  const scheme = normalizeGradeSchemeSettings(schemeInput);
  const display = normalizeResultCardDisplaySettings(displayInput);
  const keys: ResultCardColumnKey[] = ['subject_name'];

  if (display.grade_detail_mode === 'annual' && policyKind === 'terminal') {
    keys.push('policy_source_grade', 'decision_points', 'adjusted_grade', 'academic_status');
    return keys.map(descriptor);
  }

  if (display.grade_detail_mode === 'term') {
    if (scheme.first_term_input_mode !== 'disabled') keys.push('first_term_average');
    if (scheme.mid_year_exam_enabled === 1) keys.push('mid_year_exam');
    if (scheme.second_term_input_mode !== 'disabled') keys.push('second_term_average');
  } else if (display.grade_detail_mode === 'monthly') {
    if (scheme.first_term_input_mode === 'monthly') keys.push('first_month', 'second_month');
    if (scheme.first_term_input_mode === 'direct') keys.push('first_term_grade');
    if (scheme.mid_year_exam_enabled === 1) keys.push('mid_year_exam');
    if (scheme.second_term_input_mode === 'monthly') keys.push('third_month', 'fourth_month');
    if (scheme.second_term_input_mode === 'direct') keys.push('second_term_grade');
  } else if (display.grade_detail_mode === 'custom') {
    keys.push(...buildResultCardColumns(scheme, display)
      .map(column => column.key)
      .filter(key => key !== 'subject_name' && key !== 'result_status' && key !== 'exemption_detail'));
  } else {
    if (display.show_first_term_average && scheme.first_term_input_mode !== 'disabled') {
      keys.push('first_term_average');
    }
    if (display.show_mid_year_exam && scheme.mid_year_exam_enabled === 1) {
      keys.push('mid_year_exam');
    }
    if (display.show_second_term_average && scheme.second_term_input_mode !== 'disabled') {
      keys.push('second_term_average');
    }
  }

  if (display.show_annual_effort && !keys.includes('annual_effort')) keys.push('annual_effort');
  if (
    policyKind !== 'terminal' &&
    display.show_final_exam &&
    scheme.final_exam_enabled === 1 &&
    !keys.includes('final_exam')
  ) keys.push('final_exam');
  if (
    policyKind !== 'terminal' &&
    display.show_completion_exam &&
    scheme.completion_exam_enabled === 1 &&
    !keys.includes('completion_exam')
  ) keys.push('completion_exam');

  if (
    policyKind === 'non_terminal' &&
    display.grade_detail_mode !== 'annual' &&
    !keys.includes('policy_source_grade')
  ) keys.push('policy_source_grade');

  // The compact non-terminal card always shows the grade its result is based on.
  const showsDecidingGrade = policyKind === 'non_terminal' && display.grade_detail_mode === 'annual';
  if (showsDecidingGrade) keys.push('effective_grade');

  keys.push('decision_points', 'adjusted_grade', 'academic_status');
  if (display.show_exemption_detail) keys.push('exemption_detail');
  return [...new Set(keys)].map(key => (
    showsDecidingGrade && key === 'effective_grade'
      ? { ...descriptor('final_grade'), key }
      : descriptor(key)
  ));
}

export function buildResultCardColumns(
  schemeInput: GradeSchemeSettingsInput,
  displayInput: unknown,
): ResultCardColumnDescriptor[] {
  const scheme = normalizeGradeSchemeSettings(schemeInput);
  const display = normalizeResultCardDisplaySettings(displayInput);
  const columns: ResultCardColumnDescriptor[] = [
    { key: 'subject_name', label: RESULT_CARD_DERIVED_COLUMN_LABELS.subject_name },
  ];
  if (display.show_first_term_inputs) {
    if (scheme.first_term_input_mode === 'monthly') {
      columns.push(
        { key: 'first_month', label: RAW_GRADE_FIELD_LABELS.first_month },
        { key: 'second_month', label: RAW_GRADE_FIELD_LABELS.second_month },
      );
    } else if (scheme.first_term_input_mode === 'direct') {
      columns.push({ key: 'first_term_grade', label: RAW_GRADE_FIELD_LABELS.first_term_grade });
    }
  }
  if (display.show_first_term_average && scheme.first_term_input_mode !== 'disabled') {
    columns.push({ key: 'first_term_average', label: RESULT_CARD_DERIVED_COLUMN_LABELS.first_term_average });
  }
  if (display.show_mid_year_exam && scheme.mid_year_exam_enabled === 1) {
    columns.push({ key: 'mid_year_exam', label: RAW_GRADE_FIELD_LABELS.mid_year_exam });
  }
  if (display.show_second_term_inputs) {
    if (scheme.second_term_input_mode === 'monthly') {
      columns.push(
        { key: 'third_month', label: RAW_GRADE_FIELD_LABELS.third_month },
        { key: 'fourth_month', label: RAW_GRADE_FIELD_LABELS.fourth_month },
      );
    } else if (scheme.second_term_input_mode === 'direct') {
      columns.push({ key: 'second_term_grade', label: RAW_GRADE_FIELD_LABELS.second_term_grade });
    }
  }
  if (display.show_second_term_average && scheme.second_term_input_mode !== 'disabled') {
    columns.push({ key: 'second_term_average', label: RESULT_CARD_DERIVED_COLUMN_LABELS.second_term_average });
  }
  if (display.show_annual_effort) {
    columns.push({ key: 'annual_effort', label: RESULT_CARD_DERIVED_COLUMN_LABELS.annual_effort });
  }
  if (display.show_final_exam && scheme.final_exam_enabled === 1) {
    columns.push({ key: 'final_exam', label: RAW_GRADE_FIELD_LABELS.final_exam });
  }
  if (display.show_completion_exam && scheme.completion_exam_enabled === 1) {
    columns.push({ key: 'completion_exam', label: RAW_GRADE_FIELD_LABELS.completion_exam });
  }
  if (display.show_final_grade) {
    columns.push({ key: 'final_grade', label: RESULT_CARD_DERIVED_COLUMN_LABELS.final_grade });
  }
  if (display.show_effective_grade) {
    columns.push({ key: 'effective_grade', label: RESULT_CARD_DERIVED_COLUMN_LABELS.effective_grade });
  }
  if (display.show_subject_status) {
    columns.push({ key: 'result_status', label: RESULT_CARD_DERIVED_COLUMN_LABELS.result_status });
  }
  if (display.show_exemption_detail) {
    columns.push({ key: 'exemption_detail', label: RESULT_CARD_DERIVED_COLUMN_LABELS.exemption_detail });
  }
  return columns;
}

const RESULT_CARD_COLUMN_KEYS = new Set<ResultCardColumnKey>([
  'subject_name',
  'first_term_grade',
  'first_month',
  'second_month',
  'first_term_average',
  'mid_year_exam',
  'second_term_grade',
  'third_month',
  'fourth_month',
  'second_term_average',
  'final_exam',
  'completion_exam',
  'annual_effort',
  'final_grade',
  'effective_grade',
  'policy_source_grade',
  'decision_points',
  'adjusted_grade',
  'academic_status',
  'result_status',
  'exemption_detail',
]);

export function snapshotResultCardColumns(input: unknown): ResultCardColumnDescriptor[] {
  if (!Array.isArray(input)) return [...LEGACY_RESULT_CARD_COLUMNS];
  const columns = input.flatMap((value): ResultCardColumnDescriptor[] => {
    if (!value || typeof value !== 'object') return [];
    const record = value as Record<string, unknown>;
    if (!RESULT_CARD_COLUMN_KEYS.has(record.key as ResultCardColumnKey)) return [];
    const key = record.key as ResultCardColumnKey;
    const fallbackLabel = key in RAW_GRADE_FIELD_LABELS
      ? RAW_GRADE_FIELD_LABELS[key as RawGradeField]
      : RESULT_CARD_DERIVED_COLUMN_LABELS[key as Exclude<ResultCardColumnKey, RawGradeField>];
    const column: ResultCardColumnDescriptor = {
      key,
      label: typeof record.label === 'string' && record.label.trim() ? record.label : fallbackLabel,
    };
    if (typeof record.label_en === 'string' && record.label_en.trim()) {
      column.label_en = record.label_en;
    }
    return [column];
  });
  return columns.length > 0 ? columns : [...LEGACY_RESULT_CARD_COLUMNS];
}

export function snapshotResultCardColumnAverages(
  input: unknown,
  columns: readonly ResultCardColumnDescriptor[],
): ResultCardColumnAverages | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const averages: ResultCardColumnAverages = {};
  for (const column of columns) {
    if (!isResultCardNumericColumnKey(column.key)) continue;
    const value = record[column.key];
    averages[column.key] = typeof value === 'number' && Number.isFinite(value)
      ? value
      : null;
  }
  return averages;
}

export function resultCardAppreciation(average: number | null, maxGrade: number): string | null {
  if (average === null || !Number.isFinite(average) || !Number.isFinite(maxGrade) || maxGrade <= 0) return null;
  const percentage = (average / maxGrade) * 100;
  if (percentage >= 90) return 'ممتاز';
  if (percentage >= 80) return 'جيد جداً';
  if (percentage >= 70) return 'جيد';
  if (percentage >= 60) return 'متوسط';
  if (percentage >= 50) return 'مقبول';
  return 'ضعيف';
}

export const RESULT_CARD_DECISION_NOTE_MAX_LENGTH = 1000;

export function normalizeResultCardDecisionNote(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized ? normalized.slice(0, RESULT_CARD_DECISION_NOTE_MAX_LENGTH) : null;
}

export function validateResultCardDecisionNote(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return 'ملاحظة أو قرار الكارت يجب أن يكون نصاً';
  if (value.trim().length > RESULT_CARD_DECISION_NOTE_MAX_LENGTH) {
    return `ملاحظة أو قرار الكارت يجب ألا يتجاوز ${RESULT_CARD_DECISION_NOTE_MAX_LENGTH} حرف`;
  }
  return null;
}
