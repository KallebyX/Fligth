// Internal mock-exam configuration: 5 disciplines × 20 questions = 100.
// This is a product rule, not a statement of regulatory certification.

export const PASS_THRESHOLD_PCT = 70;
export const EXAM_SUBJECT_SLUGS = ["regulamentos", "meteorologia", "navegacao", "teoria-voo", "conhecimentos-tecnicos"] as const;
export const QUESTIONS_PER_SUBJECT = 20;
export const EXAM_QUESTION_COUNT = EXAM_SUBJECT_SLUGS.length * QUESTIONS_PER_SUBJECT;
const subjectSlugs = new Set<string>(EXAM_SUBJECT_SLUGS);

export function hasExpectedExamSubjects(subjects: readonly { slug: string }[]): boolean {
  return subjects.length === EXAM_SUBJECT_SLUGS.length &&
    new Set(subjects.map(s => s.slug)).size === EXAM_SUBJECT_SLUGS.length &&
    subjects.every(s => subjectSlugs.has(s.slug));
}

export function isExamQuestionIds(ids: unknown): ids is number[] {
  return Array.isArray(ids) && ids.length === EXAM_QUESTION_COUNT &&
    ids.every(id => Number.isSafeInteger(id) && id > 0) &&
    new Set(ids).size === EXAM_QUESTION_COUNT;
}

export function hasCompleteExamShape(questions: readonly Pick<ExamQuestion, "id" | "subject_slug">[]): boolean {
  if (!Array.isArray(questions) || questions.length !== EXAM_QUESTION_COUNT ||
      !questions.every(q => q && typeof q === "object" && subjectSlugs.has(q.subject_slug)) ||
      !isExamQuestionIds(questions.map(q => q.id))) return false;
  const counts = new Map<string, number>();
  for (const q of questions) counts.set(q.subject_slug, (counts.get(q.subject_slug) ?? 0) + 1);
  return EXAM_SUBJECT_SLUGS.every(slug => counts.get(slug) === QUESTIONS_PER_SUBJECT);
}

export function matchesExamQuestionIds(questions: readonly Pick<ExamQuestion, "id" | "subject_slug">[], ids: unknown): boolean {
  if (!hasCompleteExamShape(questions) || !isExamQuestionIds(ids)) return false;
  const actual = new Set(questions.map(q => q.id));
  return ids.every(id => actual.has(id));
}

export type ExamQuestion = {
  id: number;
  subject_slug: string;
  correct: "A" | "B" | "C" | "D";
};

export type ExamAnswers = Record<number, "A" | "B" | "C" | "D" | null>;

export function isValidExamAnswers(answers: unknown, ids: readonly number[]): answers is ExamAnswers {
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return false;
  const allowed = new Set(ids.map(String));
  return Object.entries(answers).every(([id, answer]) => allowed.has(id) &&
    (answer === null || answer === "A" || answer === "B" || answer === "C" || answer === "D"));
}

export type SubjectScore = { correct: number; total: number; pct: number; passed: boolean };

export type ExamResult = {
  total_correct: number;
  total: number;
  by_subject: Record<string, SubjectScore>;
  passed: boolean;
};

export function scoreExam(answers: ExamAnswers, questions: ExamQuestion[]): ExamResult {
  const by_subject: Record<string, SubjectScore> = {};
  let total_correct = 0;

  for (const q of questions) {
    const slug = q.subject_slug;
    if (!subjectSlugs.has(slug)) continue;
    by_subject[slug] ??= { correct: 0, total: 0, pct: 0, passed: false };
    by_subject[slug].total += 1;

    const a = answers[q.id];
    if (a && a === q.correct) {
      by_subject[slug].correct += 1;
      total_correct += 1;
    }
  }

  let passed = hasCompleteExamShape(questions);
  for (const s of Object.values(by_subject)) {
    s.pct = s.total === 0 ? 0 : Math.round((s.correct / s.total) * 100);
    s.passed = s.total > 0 && s.correct * 100 >= s.total * PASS_THRESHOLD_PCT;
    if (!s.passed) passed = false;
  }

  return { total_correct, total: questions.length, by_subject, passed };
}
