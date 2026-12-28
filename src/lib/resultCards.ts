import {
  enabledRawGradeFields,
  normalizeGradeSchemeSettings,
  type GradeSchemeSettings,
  type RawGradeField,
} from './gradeScheme.ts';
import { roundGradeFraction, type FractionRoundingMode } from './gradePolicy.ts';
import {
  isResultCardNumericColumnKey,
  resultCardAppreciation,
  type ResultCardColumnAverages,
  type ResultCardColumnDescriptor,
  type ResultCardNumericColumnKey,
} from './resultCardPresentation.ts';

export type ResultCardAcademicStatus = 'ناجح' | 'راسب' | 'مكمل';
export type ResultCardOverallStatus = ResultCardAcademicStatus | 'غير مكتمل';
export type ResultCardMode = 'partial' | 'complete';

export interface ResultCardSubject {
  id: number;
  subject_name: string;
  appears_in_report_card: number;
  counts_in_average: number;
}

export interface ResultCardSubjectPartitions {
  applicableSubjects: ResultCardSubject[];
  displaySubjects: ResultCardSubject[];
  countedSubjects: ResultCardSubject[];
}

export interface ResultCardGrade {
  subject_id: number;
  subject_name: string;
  first_term_grade: number | null;
  first_month: number | null;
  second_month: number | null;
  first_term_average: number | null;
  mid_year_exam: number | null;
  second_term_grade: number | null;
  third_month: number | null;
  fourth_month: number | null;
  second_term_average: number | null;
  annual_effort: number | null;
  final_exam: number | null;
  final_grade: number | null;
  completion_exam: number | null;
  grade_after_completion: number | null;
  effective_grade: number | null;
  result_status: ResultCardAcademicStatus | null;
  exemption_status: number | null;
}

export interface ResultCardAcademicYear {
  id: number;
  name: string;
}

export interface ResultCardSettings extends GradeSchemeSettings {
  max_grade: number;
  passing_grade: number;
  exemption_grade: number;
  general_exemption_average_grade: number;
  general_exemption_min_subject_grade: number;
  exemption_enabled?: number | boolean;
  minimum_monthly_exams_per_term?: number;
  fraction_rounding_mode?: FractionRoundingMode;
}

export interface ResultCardIncompleteSubject {
  subject_id: number;
  subject_name: string;
  missing_fields: string[];
}

export type ResultCardEvaluation =
  | {
      ok: true;
      academicYear: ResultCardAcademicYear;
      grades: ResultCardGrade[];
      counted_grades: ResultCardGrade[];
      card_mode: ResultCardMode;
      required_fields: RawGradeField[];
      incomplete_subjects: ResultCardIncompleteSubject[];
      summary: {
        total_subjects: number;
        pass_count: number;
        completion_count: number;
        fail_count: number;
        exempt_count: number;
        annual_effort_average: number | null;
        min_annual_effort: number | null;
        overall_average: number | null;
        appreciation: string | null;
        general_exemption_eligible: boolean | null;
        overall_result_status: ResultCardOverallStatus;
      };
    }
  | {
      ok: false;
      code: 'no_active_academic_year' | 'no_active_subjects';
    };

const VALID_RESULT_STATUSES: readonly ResultCardAcademicStatus[] = [
  'ناجح',
  'راسب',
  'مكمل',
];

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function blankGrade(subject: ResultCardSubject): ResultCardGrade {
  return {
    subject_id: subject.id,
    subject_name: subject.subject_name,
    first_term_grade: null,
    first_month: null,
    second_month: null,
    first_term_average: null,
    mid_year_exam: null,
    second_term_grade: null,
    third_month: null,
    fourth_month: null,
    second_term_average: null,
    annual_effort: null,
    final_exam: null,
    final_grade: null,
    completion_exam: null,
    grade_after_completion: null,
    effective_grade: null,
    result_status: null,
    exemption_status: null,
  };
}

function roundedAverage(values: number[], mode?: FractionRoundingMode): number | null {
  if (values.length === 0) return null;
  return roundGradeFraction(values.reduce((sum, value) => sum + value, 0) / values.length, mode);
}

function missingAnnualGradeFields(
  grade: ResultCardGrade,
  settings: ResultCardSettings,
): string[] {
  const missing: string[] = [];
  const minimumMonthly = settings.minimum_monthly_exams_per_term === 1 ? 1 : 2;
  if (settings.first_term_input_mode === 'monthly') {
    const fields: Array<'first_month' | 'second_month'> = ['first_month', 'second_month'];
    const entered = fields.filter(field => isFiniteNumber(grade[field])).length;
    if (entered < minimumMonthly) missing.push(...fields.filter(field => !isFiniteNumber(grade[field])));
  } else if (settings.first_term_input_mode === 'direct' && !isFiniteNumber(grade.first_term_grade)) {
    missing.push('first_term_grade');
  }
  if (settings.mid_year_exam_enabled === 1 && !isFiniteNumber(grade.mid_year_exam)) {
    missing.push('mid_year_exam');
  }
  if (settings.second_term_input_mode === 'monthly') {
    const fields: Array<'third_month' | 'fourth_month'> = ['third_month', 'fourth_month'];
    const entered = fields.filter(field => isFiniteNumber(grade[field])).length;
    if (entered < minimumMonthly) missing.push(...fields.filter(field => !isFiniteNumber(grade[field])));
  } else if (settings.second_term_input_mode === 'direct' && !isFiniteNumber(grade.second_term_grade)) {
    missing.push('second_term_grade');
  }
  return missing;
}

/**
 * The caller supplies the canonical applicable set (active assignments joined
 * to active, same-school subjects). Display and aggregate flags are intentionally
 * independent and are partitioned once here for every Result Card calculation.
 */
export function partitionResultCardSubjects(
  applicableSubjects: ResultCardSubject[],
): ResultCardSubjectPartitions {
  return {
    applicableSubjects,
    displaySubjects: applicableSubjects.filter(
      (subject) => subject.appears_in_report_card === 1,
    ),
    countedSubjects: applicableSubjects.filter(
      (subject) => subject.counts_in_average === 1,
    ),
  };
}

function expectsResultCardColumn(
  grade: ResultCardGrade | undefined,
  key: ResultCardNumericColumnKey,
  settings: ResultCardSettings,
  generalExemptionEligible: boolean | null,
): boolean {
  if (key === 'final_exam') {
    return !grade || (
      grade.exemption_status !== 1 && generalExemptionEligible !== true
    );
  }
  if (key === 'completion_exam') {
    return !!grade &&
      settings.completion_exam_enabled === 1 &&
      isFiniteNumber(grade.final_grade) &&
      grade.final_grade < settings.passing_grade;
  }
  return true;
}

export function calculateResultCardColumnAverages(
  activeSubjects: ResultCardSubject[],
  grades: ResultCardGrade[],
  settingsInput: ResultCardSettings,
  visibleColumns: readonly ResultCardColumnDescriptor[],
  generalExemptionEligible: boolean | null,
): ResultCardColumnAverages {
  const settings: ResultCardSettings = {
    ...settingsInput,
    ...normalizeGradeSchemeSettings(settingsInput),
  };
  const countedSubjectIds = activeSubjects
    .filter((subject) => subject.counts_in_average === 1)
    .map((subject) => subject.id);
  const gradesBySubject = new Map(grades.map((grade) => [grade.subject_id, grade]));
  const averages: ResultCardColumnAverages = {};

  for (const column of visibleColumns) {
    if (!isResultCardNumericColumnKey(column.key)) continue;
    const key = column.key;
    if (countedSubjectIds.length === 0) {
      averages[key] = null;
      continue;
    }

    const expectedGrades = countedSubjectIds
      .map((subjectId) => gradesBySubject.get(subjectId))
      .filter((grade) => expectsResultCardColumn(
        grade,
        key,
        settings,
        generalExemptionEligible,
      ));
    if (expectedGrades.length === 0 || expectedGrades.some((grade) =>
      !grade || !isFiniteNumber(grade[key])
    )) {
      averages[key] = null;
      continue;
    }
    averages[key] = roundedAverage(
      expectedGrades.map((grade) => grade?.[key] as number),
      settings.fraction_rounding_mode,
    );
  }

  return averages;
}

export function evaluateResultCard(
  applicableSubjects: ResultCardSubject[],
  grades: ResultCardGrade[],
  settingsInput: ResultCardSettings,
  academicYear: ResultCardAcademicYear | null,
  gradeBasis: 'effective_grade' | 'annual_effort' = 'effective_grade',
  // Only for cards without an annual policy; a policy applies its own limit.
  maxCompletionSubjects: number | null = null,
): ResultCardEvaluation {
  if (!academicYear) {
    return { ok: false, code: 'no_active_academic_year' };
  }

  if (applicableSubjects.length === 0) {
    return { ok: false, code: 'no_active_subjects' };
  }

  const scheme = normalizeGradeSchemeSettings(settingsInput);
  const settings: ResultCardSettings = { ...settingsInput, ...scheme };
  const requiredFields = enabledRawGradeFields(settings).filter(
    (field) => field !== 'completion_exam' && (gradeBasis !== 'annual_effort' || field !== 'final_exam'),
  );
  const gradesBySubject = new Map(grades.map((grade) => [grade.subject_id, grade]));
  const { displaySubjects, countedSubjects } = partitionResultCardSubjects(
    applicableSubjects,
  );
  // Preserve the pre-applicability behavior: an official card requires at
  // least one visible subject row. Hidden counted subjects may affect an
  // otherwise visible card, but must never produce an empty "successful" card.
  if (displaySubjects.length === 0) {
    return { ok: false, code: 'no_active_subjects' };
  }
  const countedSubjectIds = new Set(countedSubjects.map((subject) => subject.id));
  const orderedGrades = applicableSubjects.map(
    (subject) => gradesBySubject.get(subject.id) ?? blankGrade(subject),
  );
  const countedGrades = orderedGrades.filter((grade) => countedSubjectIds.has(grade.subject_id));

  const annualDataComplete = countedGrades.length > 0 && countedGrades.every(
    (grade) => missingAnnualGradeFields(grade, settings).length === 0
      && isFiniteNumber(grade.annual_effort),
  );
  const annualEfforts = annualDataComplete
    ? countedGrades.map((grade) => grade.annual_effort as number)
    : [];
  const annualEffortAverage = annualDataComplete ? roundedAverage(annualEfforts, settings.fraction_rounding_mode) : null;
  const minAnnualEffort = annualDataComplete ? Math.min(...annualEfforts) : null;
  const exemptionEnabled = gradeBasis !== 'annual_effort' &&
    settings.exemption_enabled !== false && settings.exemption_enabled !== 0;
  const generalExemptionEligible = !exemptionEnabled
    ? false
    : annualDataComplete
      ? annualEffortAverage !== null &&
        annualEffortAverage >= settings.general_exemption_average_grade &&
        minAnnualEffort !== null &&
        minAnnualEffort >= settings.general_exemption_min_subject_grade
      : null;

  // General exemption is a card-level academic decision. It may complete the
  // presentation without mutating the persisted grade row or its individual flag.
  const evaluatedGrades = orderedGrades.map((grade) => {
    if (
      scheme.final_exam_enabled === 1 &&
      generalExemptionEligible === true &&
      !isFiniteNumber(grade.final_exam) &&
      isFiniteNumber(grade.annual_effort)
    ) {
      return {
        ...grade,
        final_grade: grade.final_grade ?? grade.annual_effort,
        effective_grade: grade.effective_grade ?? grade.annual_effort,
        result_status: grade.result_status ?? 'ناجح',
      } as ResultCardGrade;
    }
    return grade;
  });

  const incompleteForGrades = (
    targetGrades: ResultCardGrade[],
  ): ResultCardIncompleteSubject[] => targetGrades.flatMap((grade): ResultCardIncompleteSubject[] => {
    const missingFields: string[] = [];
    if (!gradesBySubject.has(grade.subject_id)) missingFields.push('grade_record');
    missingFields.push(...missingAnnualGradeFields(grade, settings));
    if (!isFiniteNumber(grade.annual_effort)) missingFields.push('annual_effort');
    // Terminal policies decide from annual effort; final-exam fields remain
    // untouched and must not turn an otherwise complete annual card partial.
    if (gradeBasis === 'annual_effort') {
      return missingFields.length > 0
        ? [{ subject_id: grade.subject_id, subject_name: grade.subject_name, missing_fields: [...new Set(missingFields)] }]
        : [];
    }
    if (
      scheme.final_exam_enabled === 1 &&
      grade.exemption_status !== 1 &&
      generalExemptionEligible !== true &&
      !isFiniteNumber(grade.final_exam)
    ) {
      missingFields.push('final_exam');
    }
    if (!isFiniteNumber(grade.final_grade)) missingFields.push('final_grade');
    if (!isFiniteNumber(grade.effective_grade)) missingFields.push('effective_grade');
    if (!grade.result_status || !VALID_RESULT_STATUSES.includes(grade.result_status)) {
      missingFields.push('result_status');
    }
    if (grade.exemption_status !== 0 && grade.exemption_status !== 1) {
      missingFields.push('exemption_status');
    }
    const uniqueMissingFields = [...new Set(missingFields)];
    return uniqueMissingFields.length > 0
      ? [{
          subject_id: grade.subject_id,
          subject_name: grade.subject_name,
          missing_fields: uniqueMissingFields,
        }]
      : [];
  });

  const displaySubjectIds = new Set(displaySubjects.map((subject) => subject.id));
  let displayGrades = evaluatedGrades.filter(
    (grade) => displaySubjectIds.has(grade.subject_id),
  );
  const countedEvaluatedGrades = evaluatedGrades.filter(
    (grade) => countedSubjectIds.has(grade.subject_id),
  );
  const incompleteSubjects = incompleteForGrades(displayGrades);
  const incompleteCountedSubjects = incompleteForGrades(countedEvaluatedGrades);

  const cardMode: ResultCardMode = incompleteSubjects.length > 0 ? 'partial' : 'complete';
  const statusAtBasis = (grade: ResultCardGrade): ResultCardAcademicStatus | null => {
    if (gradeBasis !== 'annual_effort') return grade.result_status;
    if (!isFiniteNumber(grade.annual_effort)) return null;
    return grade.annual_effort >= settings.passing_grade ? 'ناجح' : 'مكمل';
  };
  if (
    maxCompletionSubjects !== null &&
    cardMode === 'complete' &&
    displayGrades.filter((grade) => statusAtBasis(grade) === 'مكمل').length > maxCompletionSubjects
  ) {
    displayGrades = displayGrades.map((grade) => (
      grade.result_status === 'مكمل' ? { ...grade, result_status: 'راسب' as const } : grade
    ));
  }
  const hasFailure = displayGrades.some((grade) => statusAtBasis(grade) === 'راسب');
  const hasCompletion = displayGrades.some((grade) => statusAtBasis(grade) === 'مكمل');
  const overallResultStatus: ResultCardOverallStatus = cardMode === 'partial'
    ? 'غير مكتمل'
    : hasFailure
      ? 'راسب'
      : hasCompletion
        ? 'مكمل'
        : 'ناجح';
  const effectiveGrades = countedEvaluatedGrades
    .map((grade) => grade[gradeBasis])
    .filter(isFiniteNumber);
  const overallAverage = countedEvaluatedGrades.length > 0 &&
    incompleteCountedSubjects.length === 0 &&
    effectiveGrades.length === countedEvaluatedGrades.length
    ? roundedAverage(effectiveGrades, settings.fraction_rounding_mode)
    : null;

  return {
    ok: true,
    academicYear,
    grades: displayGrades,
    counted_grades: countedEvaluatedGrades,
    card_mode: cardMode,
    required_fields: requiredFields,
    incomplete_subjects: incompleteSubjects,
    summary: {
      total_subjects: displayGrades.length,
      pass_count: displayGrades.filter((grade) => statusAtBasis(grade) === 'ناجح').length,
      completion_count: displayGrades.filter((grade) => statusAtBasis(grade) === 'مكمل').length,
      fail_count: displayGrades.filter((grade) => statusAtBasis(grade) === 'راسب').length,
      exempt_count: displayGrades.filter((grade) => grade.exemption_status === 1).length,
      annual_effort_average: annualEffortAverage,
      min_annual_effort: minAnnualEffort,
      overall_average: overallAverage,
      appreciation: resultCardAppreciation(overallAverage, settings.max_grade),
      general_exemption_eligible: generalExemptionEligible,
      overall_result_status: overallResultStatus,
    },
  };
}
