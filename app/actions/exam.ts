"use server";

import { revalidatePath } from "next/cache";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { scoreExam, hasExpectedExamSubjects, hasCompleteExamShape, isExamQuestionIds, matchesExamQuestionIds, isValidExamAnswers, QUESTIONS_PER_SUBJECT, type ExamAnswers, type ExamQuestion } from "@/lib/exam/scoring";
import { evaluateBadges } from "@/lib/badges";
import { recordActivity } from "@/lib/activities";


export type StartExamResult =
  | {
      ok: true;
      attemptId: string;
      questions: {
        id: number;
        subject_slug: string;
        subject_name: string;
        stem: string;
        choices: Record<"A" | "B" | "C" | "D", string>;
      }[];
    }
  | { ok: false; error: string };

export async function startExam(): Promise<StartExamResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "unauthenticated" };

  const { data: subjects, error: subjectError } = await supabase
    .from("subjects")
    .select("id, slug, name")
    .order("order_index");
  if (subjectError || !subjects || !hasExpectedExamSubjects(subjects)) return { ok: false, error: "exam_unavailable" };

  // For each subject, pick 20 random questions.
  // We use a service client to bypass RLS on the `questions` table —
  // the row data leaving the server is sanitized to never include `correct`.
  const service = createServiceClient();

  const all: NonNullable<StartExamResult & { ok: true }>["questions"] = [];

  for (const subj of subjects) {
    const { data, error: poolError } = await service
      .from("questions")
      .select("id, stem, choice_a, choice_b, choice_c, choice_d")
      .eq("subject_id", subj.id)
      .eq("kind", "multiple_choice")
      .limit(200);

    if (poolError || !data || data.length < QUESTIONS_PER_SUBJECT) return { ok: false, error: "exam_unavailable" };
    const pool = [...data];
    // Shuffle only complete subject pools; never create a shortened exam.
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const picked = pool.slice(0, QUESTIONS_PER_SUBJECT);

    for (const q of picked) {
      all.push({
        id: q.id,
        subject_slug: subj.slug,
        subject_name: subj.name,
        stem: q.stem,
        choices: { A: q.choice_a, B: q.choice_b, C: q.choice_c, D: q.choice_d },
      });
    }
  }

  if (!hasCompleteExamShape(all)) return { ok: false, error: "exam_unavailable" };

  // Persist the attempt with the sequence of question IDs so we can score later.
  const { data: attempt, error } = await supabase
    .from("mock_exam_attempts")
    .insert({
      user_id: user.id,
      started_at: new Date().toISOString(),
      answers: { question_ids: all.map((q) => q.id) },
    })
    .select("id")
    .single();
  if (error || !attempt) return { ok: false, error: error?.message ?? "insert_failed" };

  return { ok: true, attemptId: attempt.id, questions: all };
}

export type SubmitExamResult =
  | {
      ok: true;
      passed: boolean;
      attemptId: string;
    }
  | { ok: false; error: string };

export async function submitExam(input: {
  attemptId: string;
  answers: ExamAnswers;
}): Promise<SubmitExamResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "unauthenticated" };

  const { data: attempt } = await supabase
    .from("mock_exam_attempts")
    .select("id, user_id, finished_at, answers")
    .eq("id", input.attemptId)
    .single();
  if (!attempt || attempt.user_id !== user.id) return { ok: false, error: "not_found" };
  if (attempt.finished_at) return { ok: false, error: "already_finished" };

  const ids = (attempt.answers as { question_ids?: unknown } | null)?.question_ids;
  if (!isExamQuestionIds(ids)) return { ok: false, error: "exam_incomplete" };
  if (!isValidExamAnswers(input.answers, ids)) return { ok: false, error: "invalid_answers" };

  const service = createServiceClient();
  const { data: questions, error: questionsError } = await service
    .from("questions")
    .select("id, subject_id, correct")
    .in("id", ids);

  const { data: subjects, error: subjectsError } = await supabase
    .from("subjects")
    .select("id, slug");
  if (questionsError || subjectsError || !questions || !subjects || !hasExpectedExamSubjects(subjects)) {
    return { ok: false, error: "exam_unavailable" };
  }
  const subjBySlug = new Map((subjects ?? []).map((s) => [s.id, s.slug]));

  const examQs: ExamQuestion[] = (questions ?? []).map((q) => ({
    id: q.id,
    subject_slug: subjBySlug.get(q.subject_id) ?? "unknown",
    correct: q.correct,
  }));

  if (!matchesExamQuestionIds(examQs, ids) || !examQs.every(q => ["A", "B", "C", "D"].includes(q.correct))) {
    return { ok: false, error: "exam_incomplete" };
  }
  const result = scoreExam(input.answers, examQs);

  const { data: saved, error: saveError } = await supabase
    .from("mock_exam_attempts")
    .update({
      finished_at: new Date().toISOString(),
      scores_by_subject: result.by_subject,
      total_correct: result.total_correct,
      passed: result.passed,
      answers: { question_ids: ids, choices: input.answers },
    })
    .eq("id", input.attemptId)
    .eq("user_id", user.id)
    .is("finished_at", null)
    .select("id")
    .maybeSingle();
  if (saveError || !saved) return { ok: false, error: "exam_not_saved" };

  await evaluateBadges(supabase, {
    userId: user.id,
    event: "exam_finished",
    data: { examPassed: result.passed },
  });

  if (result.passed) {
    await recordActivity(user.id, "exam_passed", {
      attempt_id: input.attemptId,
      total_correct: result.total_correct,
    });
  }

  revalidatePath("/profile");
  return { ok: true, passed: result.passed, attemptId: input.attemptId };
}
