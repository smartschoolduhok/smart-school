import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createServer } from 'vite';

import { signJWT } from '../src/lib/jwtSecurity.ts';
import { fixture, root } from './helpers/teaching-load-matrix-fixture.mjs';

const vite = await createServer({ root, appType: 'custom', server: { middlewareMode: true, hmr: false } });
const { default: app } = await vite.ssrLoadModule('/src/worker.ts');
after(() => vite.close());

const secret = 'generated-grade-policy-api-test-secret-only';
const tokens = {
  owner: await signJWT({ id: 1, email: 'owner@matrix.test', auth_version: 1 }, secret),
  teacher: await signJWT({ id: 3, email: 'teacher@matrix.test', auth_version: 1 }, secret),
  admin: await signJWT({ id: 2, email: 'admin@matrix.test', auth_version: 1 }, secret),
};

function gradeFixture(t) {
  const f = fixture();
  t.after(() => f.db.close());
  f.db.exec(`
    INSERT INTO grade_settings(school_id,updated_by_user_id) VALUES(1,1);
    UPDATE classes SET name='الثالث المتوسط',stage='متوسط' WHERE id=1;
    UPDATE classes SET name='الرابع العلمي',stage='إعدادي' WHERE id=2;
    INSERT INTO subjects(id,school_id,class_id,section_id,name,status,order_index,counts_in_average)
    VALUES(7,1,1,NULL,'Physics','active',4,1),(8,1,2,NULL,'Chemistry','active',2,1);
    INSERT INTO students(id,school_id,student_number,full_name,gender,status,class_id,section_id)
    VALUES(1,1,'T-1','Terminal Student','ذكر','active',1,1),
          (2,1,'N-1','Non-terminal Student','أنثى','active',2,NULL);
    INSERT INTO student_enrollments(
      school_id,student_id,academic_year_id,class_id,section_id,status,created_by_user_id,updated_by_user_id
    ) VALUES(1,1,1,1,1,'active',1,1),(1,2,1,2,NULL,'active',1,1);
    INSERT INTO student_subjects(id,school_id,student_id,subject_id,class_id,section_id,is_active,assigned_by_user_id)
    VALUES(101,1,1,1,1,1,1,1),(102,1,1,2,1,1,1,1),(103,1,1,3,1,1,1,1),(104,1,1,7,1,1,1,1),
          (105,1,2,4,2,NULL,1,1),(106,1,2,8,2,NULL,1,1);
    INSERT INTO grades(
      id,school_id,student_subject_id,first_month,second_month,mid_year_exam,third_month,fourth_month,
      final_exam,is_active,updated_by_user_id
    ) VALUES
      (101,1,101,44,NULL,44,44,NULL,NULL,1,1),
      (102,1,102,35,NULL,35,35,NULL,NULL,1,1),
      (103,1,103,29,NULL,29,29,NULL,NULL,1,1),
      (104,1,104,46,NULL,46,46,NULL,NULL,1,1),
      (105,1,105,90,NULL,90,90,NULL,NULL,1,1),
      (106,1,106,80,NULL,80,80,NULL,NULL,1,1);
  `);
  return f;
}

async function api(f, role, method, path, body) {
  const response = await app.request(`http://localhost${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokens[role]}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, { DB: f.d1, JWT_SECRET: secret, APP_ENV: 'test' });
  return { status: response.status, body: await response.json() };
}

const terminalDraft = {
  school_id: 1,
  academic_year_id: 1,
  class_id: 1,
  policy_kind: 'terminal',
  pass_mark: 50,
  decision_points: 10,
  decision_allocation_mode: 'optimal',
  decision_points_outcome_only: 1,
  max_completion_subjects: 3,
  exemption_enabled: 0,
  individual_exemption_grade: 90,
  general_exemption_average_grade: 85,
  general_exemption_min_subject_grade: 75,
  ministerial_entry_mode: 'pass_or_completion',
  ministerial_max_failed_subjects: 3,
  minimum_monthly_exams_per_term: 1,
  fraction_rounding_mode: 'ceil',
  source_reference: 'وزارة التربية / ضوابط 2026-2027 التجريبية',
};

const nonTerminalDraft = {
  ...terminalDraft,
  class_id: 2,
  policy_kind: 'non_terminal',
  decision_points: 5,
  exemption_enabled: 1,
  ministerial_entry_mode: 'none',
  ministerial_max_failed_subjects: 0,
};

test('policy lifecycle is tenant-scoped, revision-guarded, logged, locked and amendable', async t => {
  const f = gradeFixture(t);
  assert.equal((await api(f, 'teacher', 'POST', '/api/grade-policies', terminalDraft)).status, 403);

  const created = await api(f, 'owner', 'POST', '/api/grade-policies', {
    ...terminalDraft,
    source_reference: '',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.status, 'draft');
  assert.equal(created.body.data.version, 1);

  const duplicate = await api(f, 'owner', 'POST', '/api/grade-policies', terminalDraft);
  assert.equal(duplicate.status, 409);

  const missingReferenceApproval = await api(f, 'owner', 'POST', `/api/grade-policies/${created.body.data.id}/approve`, {
    school_id: 1,
    revision: created.body.data.revision,
  });
  assert.equal(missingReferenceApproval.status, 400);

  const updated = await api(f, 'owner', 'PUT', `/api/grade-policies/${created.body.data.id}`, {
    school_id: 1,
    revision: created.body.data.revision,
    notes: 'ضوابط دخول سنوية',
    source_reference: terminalDraft.source_reference,
    change_reason: 'استكمال التوثيق',
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.data.revision, 1);

  const stale = await api(f, 'owner', 'PUT', `/api/grade-policies/${created.body.data.id}`, {
    school_id: 1,
    revision: 0,
    notes: 'stale',
  });
  assert.equal(stale.status, 409);

  const approved = await api(f, 'owner', 'POST', `/api/grade-policies/${created.body.data.id}/approve`, {
    school_id: 1,
    revision: updated.body.data.revision,
    change_reason: 'اعتماد القرار',
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.data.status, 'approved');

  const locked = await api(f, 'owner', 'POST', `/api/grade-policies/${created.body.data.id}/lock`, {
    school_id: 1,
    revision: approved.body.data.revision,
    change_reason: 'قفل النتائج',
  });
  assert.equal(locked.status, 200, JSON.stringify(locked.body));
  assert.equal(locked.body.data.status, 'locked');

  const deniedEdit = await api(f, 'owner', 'PUT', `/api/grade-policies/${created.body.data.id}`, {
    school_id: 1,
    revision: locked.body.data.revision,
    decision_points: 20,
  });
  assert.equal(deniedEdit.status, 409);

  const amended = await api(f, 'owner', 'POST', `/api/grade-policies/${created.body.data.id}/amend`, {
    school_id: 1,
    revision: locked.body.data.revision,
    decision_points: 5,
    change_reason: 'كتاب وزاري لاحق',
  });
  assert.equal(amended.status, 201, JSON.stringify(amended.body));
  assert.equal(amended.body.data.version, 2);
  assert.equal(amended.body.data.status, 'draft');
  assert.equal(amended.body.data.decision_points, 5);
  assert.equal(f.db.prepare('SELECT is_current FROM academic_grade_policies WHERE id=?').get(created.body.data.id).is_current, 0);

  const outcomeDuringDraft = await api(f, 'owner', 'GET', '/api/academic-outcomes/students/1?academic_year_id=1');
  assert.equal(outcomeDuringDraft.status, 200, JSON.stringify(outcomeDuringDraft.body));
  assert.equal(outcomeDuringDraft.body.data.policy.id, created.body.data.id);
  assert.equal(outcomeDuringDraft.body.data.policy.status, 'locked');

  const history = await api(f, 'owner', 'GET', `/api/grade-policies/${created.body.data.id}/history`);
  assert.equal(history.status, 200);
  assert.deepEqual(history.body.data.map(row => row.action), ['created', 'amended', 'locked', 'approved', 'updated', 'created']);
  assert.equal(history.body.data[0].policy_version, 2);

  const approvedAmendment = await api(f, 'owner', 'POST', `/api/grade-policies/${amended.body.data.id}/approve`, {
    school_id: 1,
    revision: amended.body.data.revision,
    change_reason: 'اعتماد الكتاب الوزاري اللاحق',
  });
  assert.equal(approvedAmendment.status, 200, JSON.stringify(approvedAmendment.body));
  const outcomeAfterApproval = await api(f, 'owner', 'GET', '/api/academic-outcomes/students/1?academic_year_id=1');
  assert.equal(outcomeAfterApproval.status, 200, JSON.stringify(outcomeAfterApproval.body));
  assert.equal(outcomeAfterApproval.body.data.policy.id, amended.body.data.id);
  assert.equal(outcomeAfterApproval.body.data.policy.version, 2);
});

test('approved policies drive terminal allocation, exemption and student-level analytics', async t => {
  const f = gradeFixture(t);
  const terminal = await api(f, 'owner', 'POST', '/api/grade-policies', terminalDraft);
  const terminalApproved = await api(f, 'owner', 'POST', `/api/grade-policies/${terminal.body.data.id}/approve`, {
    school_id: 1,
    revision: terminal.body.data.revision,
  });
  assert.equal(terminalApproved.status, 200, JSON.stringify(terminalApproved.body));

  const nonTerminal = await api(f, 'owner', 'POST', '/api/grade-policies', nonTerminalDraft);
  const nonTerminalApproved = await api(f, 'owner', 'POST', `/api/grade-policies/${nonTerminal.body.data.id}/approve`, {
    school_id: 1,
    revision: nonTerminal.body.data.revision,
  });
  assert.equal(nonTerminalApproved.status, 200, JSON.stringify(nonTerminalApproved.body));

  const terminalOutcome = await api(f, 'owner', 'GET', '/api/academic-outcomes/students/1?academic_year_id=1');
  assert.equal(terminalOutcome.status, 200, JSON.stringify(terminalOutcome.body));
  assert.equal(terminalOutcome.body.data.outcome.academic_status, 'completion');
  assert.equal(terminalOutcome.body.data.outcome.ministerial_eligibility, 'eligible');
  assert.equal(terminalOutcome.body.data.outcome.decision_points_used, 10);
  assert.deepEqual(
    terminalOutcome.body.data.outcome.subjects.map(row => [row.source_grade, row.decision_points, row.adjusted_grade]),
    [[44, 6, 50], [35, 0, 35], [29, 0, 29], [46, 4, 50]],
  );

  const studentGrades = await api(f, 'owner', 'GET', '/api/students/1/grades');
  assert.equal(studentGrades.status, 200, JSON.stringify(studentGrades.body));
  assert.equal(studentGrades.body.data.settings.minimum_monthly_exams_per_term, 1);
  assert.equal(studentGrades.body.data.academic_policy.id, terminal.body.data.id);
  assert.equal(studentGrades.body.data.academic_outcome.outcome.decision_points_used, 10);

  const cardPreview = await api(f, 'owner', 'POST', '/api/result-cards/preview-student/1', { school_id: 1 });
  assert.equal(cardPreview.status, 200, JSON.stringify(cardPreview.body));
  const cardData = cardPreview.body.data.card.card_data_parsed;
  assert.equal(cardData.schema_version, 7);
  assert.equal(cardData.design_version, 'modern_official_v1');
  assert.equal(cardData.academic_policy.id, terminal.body.data.id);
  assert.equal(cardData.summary.academic_status, 'مكمل');
  assert.equal(cardData.summary.ministerial_eligibility, 'مؤهل للدخول الوزاري');
  assert.equal(cardData.summary.decision_points_used, 10);
  assert.equal(cardData.card_mode, 'complete');
  assert.equal(cardData.summary.overall_result_status, 'مكمل');
  assert.deepEqual(cardData.incomplete_subjects, []);
  assert.equal(cardData.required_fields.includes('final_exam'), false);
  assert.equal(cardData.subjects[0].final_exam, null);
  assert.deepEqual(cardData.subjects.map(row => row.decision_points), [6, 0, 0, 4]);

  const exemptOutcome = await api(f, 'owner', 'GET', '/api/academic-outcomes/students/2?academic_year_id=1');
  assert.equal(exemptOutcome.status, 200, JSON.stringify(exemptOutcome.body));
  assert.equal(exemptOutcome.body.data.outcome.exemption_status, 'general');
  assert.equal(exemptOutcome.body.data.outcome.academic_status, 'pass');

  const terminalCard = await api(f, 'owner', 'POST', '/api/result-cards/generate-student/1', {
    school_id: 1,
    exam_round: 'الدور الأول',
  });
  assert.equal(terminalCard.status, 200, JSON.stringify(terminalCard.body));
  const terminalPublished = await api(
    f,
    'owner',
    'PUT',
    `/api/result-cards/${terminalCard.body.data.card.id}/publish`,
    { school_id: 1, expected_revision: 0, note: 'اختبار التحليل المنشور' },
  );
  assert.equal(terminalPublished.status, 200, JSON.stringify(terminalPublished.body));

  const nonTerminalCard = await api(f, 'owner', 'POST', '/api/result-cards/generate-student/2', {
    school_id: 1,
    exam_round: 'الدور الأول',
  });
  assert.equal(nonTerminalCard.status, 200, JSON.stringify(nonTerminalCard.body));
  const nonTerminalPublished = await api(
    f,
    'owner',
    'PUT',
    `/api/result-cards/${nonTerminalCard.body.data.card.id}/publish`,
    { school_id: 1, expected_revision: 0, note: 'اختبار التحليل المنشور' },
  );
  assert.equal(nonTerminalPublished.status, 200, JSON.stringify(nonTerminalPublished.body));

  const summary = await api(f, 'owner', 'GET', '/api/academic-outcomes/summary?school_id=1&academic_year_id=1');
  assert.equal(summary.status, 200, JSON.stringify(summary.body));
  assert.equal(summary.body.data.evaluated_students, 2);
  assert.equal(summary.body.data.pass_count, 1);
  assert.equal(summary.body.data.completion_count, 1);
  assert.equal(summary.body.data.general_exemption_count, 1);
  assert.equal(summary.body.data.ministerial_eligible_count, 1);
  assert.deepEqual(summary.body.data.missing_policy_class_ids, []);
  assert.equal(summary.body.data.published.published_students, 2);
  assert.equal(summary.body.data.published.pass_count, 1);
  assert.equal(summary.body.data.published.completion_count, 1);
  assert.equal(summary.body.data.published.general_exemption_count, 1);
  assert.equal(summary.body.data.published.ministerial_eligible_count, 1);
  assert.equal(summary.body.data.published.awaiting_transition_count, 1);
  assert.equal(summary.body.data.published.students[0].policy_version, 1);
  assert.match(summary.body.data.published.students[0].result_card_number, /^RC-/);
});

test('terminal cards use annual decisions while preserving raw finals and incomplete annual inputs', async t => {
  const f = gradeFixture(t);
  f.db.exec(`UPDATE grades SET first_month=CASE WHEN id IN (101,102) THEN 45 ELSE 80 END,
    mid_year_exam=CASE WHEN id IN (101,102) THEN 45 ELSE 80 END,
    third_month=CASE WHEN id IN (101,102) THEN 45 ELSE 80 END WHERE id BETWEEN 101 AND 104`);
  const created = await api(f, 'owner', 'POST', '/api/grade-policies', terminalDraft);
  assert.equal(created.status, 201);
  assert.equal((await api(f, 'owner', 'POST', `/api/grade-policies/${created.body.data.id}/approve`, {
    school_id: 1, revision: created.body.data.revision,
  })).status, 200);
  const before = f.db.prepare('SELECT * FROM grades ORDER BY id').all();
  const preview = await api(f, 'owner', 'POST', '/api/result-cards/preview-student/1', { school_id: 1 });
  assert.equal(preview.status, 200);
  const data = preview.body.data.card.card_data_parsed;
  assert.equal(data.card_mode, 'complete');
  assert.equal(data.summary.overall_result_status, 'ناجح');
  assert.equal(data.summary.pass_count, 4);
  assert.equal(data.summary.completion_count, 0);
  assert.equal(data.summary.fail_count, 0);
  assert.equal(data.summary.decision_points_used, 10);
  assert.deepEqual(data.subjects.map(row => [row.policy_source_grade, row.decision_points, row.adjusted_grade]),
    [[45, 5, 50], [45, 5, 50], [80, 0, 80], [80, 0, 80]]);
  assert.ok(data.subjects.every(row => row.final_exam === null && row.final_grade === null));
  assert.deepEqual(f.db.prepare('SELECT * FROM grades ORDER BY id').all(), before);

  f.db.exec('UPDATE grades SET mid_year_exam=NULL WHERE id=101');
  const incomplete = await api(f, 'owner', 'POST', '/api/result-cards/preview-student/1', { school_id: 1 });
  assert.equal(incomplete.status, 200);
  const partial = incomplete.body.data.card.card_data_parsed;
  assert.equal(partial.card_mode, 'partial');
  assert.equal(partial.summary.overall_result_status, 'غير مكتمل');
  assert.ok(partial.incomplete_subjects[0].missing_fields.includes('mid_year_exam'));
  assert.equal(partial.incomplete_subjects[0].missing_fields.includes('final_exam'), false);
});

async function approvePolicy(f, draft) {
  const created = await api(f, 'owner', 'POST', '/api/grade-policies', draft);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const approved = await api(f, 'owner', 'POST', `/api/grade-policies/${created.body.data.id}/approve`, { school_id: 1, revision: created.body.data.revision });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
}

test('grades accept both digit systems, reject other text, and can be cleared', async t => {
  const f = gradeFixture(t);
  const put = first_month => api(f, 'owner', 'PUT', '/api/grades/101', { school_id: 1, first_month });
  const stored = () => f.db.prepare('SELECT first_month FROM grades WHERE id=101').get().first_month;
  assert.equal((await put('٧٥')).status, 200);
  assert.equal(stored(), 75);
  assert.equal((await put('۶۵٫۵')).status, 200);
  assert.equal(stored(), 65.5);
  for (const bad of ['1e1', 'غائب', '7 5', '0x10', '٧٥٠', '-1']) assert.equal((await put(bad)).status, 400, bad);
  assert.equal(stored(), 65.5);

  const bulk = await api(f, 'owner', 'POST', '/api/grades/bulk-entry', { school_id: 1, entries: [{ grade_id: 101, first_month: '' }, { grade_id: 102, first_month: '٨٠' }] });
  assert.equal(bulk.status, 200, JSON.stringify(bulk.body));
  assert.equal(stored(), null);
  assert.deepEqual(f.db.prepare('SELECT grade_id,old_value,new_value FROM grade_change_logs ORDER BY id').all().map(row => ({ ...row })), [
    { grade_id: 101, old_value: '44', new_value: '75' },
    { grade_id: 101, old_value: '75', new_value: '65.5' },
    { grade_id: 101, old_value: '65.5', new_value: null },
    { grade_id: 102, old_value: '35', new_value: '80' },
  ]);
});

test('a non-terminal card agrees with itself after decision points', async t => {
  const f = gradeFixture(t);
  f.db.exec(`UPDATE grades SET first_month=30,mid_year_exam=30,third_month=30,final_exam=30 WHERE id=105;
    UPDATE grades SET first_month=48,mid_year_exam=48,third_month=48,final_exam=48 WHERE id=106;`);
  await approvePolicy(f, nonTerminalDraft);
  const preview = async () => (await api(f, 'owner', 'POST', '/api/result-cards/preview-student/2', { school_id: 1 })).body.data.card.card_data_parsed;
  const card = await preview();
  assert.equal(card.summary.overall_result_status, 'مكمل');
  assert.deepEqual([card.summary.pass_count, card.summary.completion_count, card.summary.fail_count], [1, 1, 0]);
  assert.deepEqual(card.subjects.map(row => [row.effective_grade, row.decision_points, row.academic_status]), [[30, 0, 'completion'], [48, 2, 'pass']]);
  const final = card.visible_columns.find(column => column.key === 'effective_grade');
  assert.deepEqual([final.label, final.label_en], ['الدرجة النهائية', 'Final grade']);
  assert.equal(card.column_averages.effective_grade, 39);

  // The policy rounds up: 49, 50, 49 is an effort of 50 and must not cost a decision point.
  f.db.exec('UPDATE grades SET first_month=49,mid_year_exam=50,third_month=49,final_exam=50 WHERE id=106');
  const rounded = await preview();
  assert.deepEqual([rounded.subjects[1].annual_effort, rounded.subjects[1].decision_points, rounded.subjects[1].academic_status], [50, 0, 'pass']);
});

test('a failed non-terminal student counts every failed subject as failed', async t => {
  const f = gradeFixture(t);
  f.db.exec('UPDATE grades SET first_month=30,mid_year_exam=30,third_month=30,final_exam=30 WHERE id IN (105,106)');
  await approvePolicy(f, { ...nonTerminalDraft, max_completion_subjects: 1 });
  const { summary, subjects } = (await api(f, 'owner', 'POST', '/api/result-cards/preview-student/2', { school_id: 1 })).body.data.card.card_data_parsed;
  assert.equal(summary.overall_result_status, 'راسب');
  assert.deepEqual([summary.pass_count, summary.completion_count, summary.fail_count], [0, 0, 2]);
  assert.ok(subjects.every(row => row.academic_status === 'fail'));
});

test('issuing a section skips students who have no grades at all', async t => {
  const f = gradeFixture(t);
  f.db.exec('UPDATE grades SET first_month=NULL,mid_year_exam=NULL,third_month=NULL WHERE id BETWEEN 101 AND 104');
  const issue = () => api(f, 'owner', 'POST', '/api/result-cards/generate-section', { school_id: 1, class_id: 1, section_id: 1 });
  const empty = await issue();
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.equal(empty.body.data.generated_count, 0);
  assert.equal(empty.body.data.skipped[0].code, 'no_grades_entered');
  assert.equal(f.db.prepare('SELECT COUNT(*) count FROM result_cards').get().count, 0);
  f.db.exec('UPDATE grades SET first_month=70 WHERE id=101');
  assert.equal((await issue()).body.data.generated_count, 1);
});

test('published analytics keeps malformed legacy JSON incomplete without failing valid cards', async t => {
  const f = gradeFixture(t);
  const insert = f.db.prepare(`
    INSERT INTO result_cards(
      school_id,student_id,class_id,academic_year_id,card_number,verification_token,
      verification_hash,student_name_snapshot,card_data_json,publication_status,
      publication_revision,published_at
    ) VALUES(1,?, ?,1,?,?,?,'Legacy Student',?,'published',1,1789297100)
  `);
  insert.run(1, 1, 'RC-BROKEN', 'legacy-broken-token', 'legacy-broken-hash', '{broken');
  insert.run(2, 2, 'RC-VALID', 'legacy-valid-token', 'legacy-valid-hash', JSON.stringify({
    student: { student_number: 'N-1' },
    summary: { academic_status_code: 'pass' },
  }));

  const response = await api(f, 'owner', 'GET', '/api/academic-outcomes/summary?school_id=1&academic_year_id=1');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const published = response.body.data.published;
  assert.equal(published.published_students, 2);
  assert.equal(published.pass_count, 1);
  assert.equal(published.incomplete_count, 1);
  assert.equal(published.awaiting_transition_count, 1);
  const malformed = published.students.find(student => student.student_id === 1);
  assert.equal(malformed.academic_status, 'incomplete');
  assert.equal(malformed.ministerial_eligibility, 'not_applicable');
  assert.equal(malformed.student_number, null);
  assert.equal(published.students.find(student => student.student_id === 2).student_number, 'N-1');
});

test('draft policies are visible but never affect official student outcomes', async t => {
  const f = gradeFixture(t);
  const created = await api(f, 'owner', 'POST', '/api/grade-policies', terminalDraft);
  assert.equal(created.status, 201);
  const list = await api(f, 'teacher', 'GET', '/api/grade-policies?school_id=1&academic_year_id=1');
  assert.equal(list.status, 200);
  assert.equal(list.body.data[0].status, 'draft');
  const outcome = await api(f, 'owner', 'GET', '/api/academic-outcomes/students/1?academic_year_id=1');
  assert.equal(outcome.status, 409);
  assert.equal(outcome.body.code, 'grade_policy_missing');
});

test('manual decision allocations are validated, versioned and preserved without rewriting raw grades', async t => {
  const f = gradeFixture(t);
  const created = await api(f, 'owner', 'POST', '/api/grade-policies', {
    ...terminalDraft,
    decision_allocation_mode: 'manual',
  });
  const approved = await api(f, 'owner', 'POST', `/api/grade-policies/${created.body.data.id}/approve`, {
    school_id: 1,
    revision: created.body.data.revision,
  });
  assert.equal(approved.status, 200);

  const invalidPartial = await api(f, 'owner', 'PUT', `/api/grade-policies/${created.body.data.id}/students/1/decision-points`, {
    school_id: 1,
    expected_version: 0,
    allocations: { 1: 1 },
    reason: 'قرار ناقص',
  });
  assert.equal(invalidPartial.status, 400, JSON.stringify(invalidPartial.body));

  const first = await api(f, 'owner', 'PUT', `/api/grade-policies/${created.body.data.id}/students/1/decision-points`, {
    school_id: 1,
    expected_version: 0,
    allocations: { 1: 6, 7: 4 },
    reason: 'تطبيق عشر درجات وفق الكتاب',
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data.decision_set.version, 1);
  assert.equal(first.body.data.outcome.decision_points_used, 10);
  assert.equal(first.body.data.outcome.ministerial_eligibility, 'eligible');

  const stale = await api(f, 'owner', 'PUT', `/api/grade-policies/${created.body.data.id}/students/1/decision-points`, {
    school_id: 1,
    expected_version: 0,
    allocations: { 1: 6 },
    reason: 'طلب متزامن قديم',
  });
  assert.equal(stale.status, 409);

  const second = await api(f, 'owner', 'PUT', `/api/grade-policies/${created.body.data.id}/students/1/decision-points`, {
    school_id: 1,
    expected_version: 1,
    allocations: { 1: 6 },
    reason: 'تعديل موثق للتوزيع',
  });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.data.decision_set.version, 2);
  const cardPreview = await api(f, 'owner', 'POST', '/api/result-cards/preview-student/1', { school_id: 1 });
  assert.equal(cardPreview.status, 200, JSON.stringify(cardPreview.body));
  assert.equal(cardPreview.body.data.card.card_data_parsed.decision_point_record.version, 2);
  assert.equal(cardPreview.body.data.card.card_data_parsed.summary.decision_points_used, 6);
  const history = await api(f, 'owner', 'GET', `/api/grade-policies/${created.body.data.id}/students/1/decision-points`);
  assert.equal(history.status, 200);
  assert.deepEqual(history.body.data.map(row => [row.version, row.is_current]), [[2, 1], [1, 0]]);
  assert.throws(() => f.db.prepare('DELETE FROM academic_grade_decision_sets WHERE version=1').run(), /grade_decision_history_preserved/);
  assert.deepEqual(
    { ...f.db.prepare('SELECT first_month,second_month,third_month,fourth_month FROM grades WHERE id=101').get() },
    { first_month: 44, second_month: null, third_month: 44, fourth_month: null },
  );
});
