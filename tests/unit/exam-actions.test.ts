import { beforeEach, describe, expect, it, vi } from "vitest";
import { EXAM_SUBJECT_SLUGS, QUESTIONS_PER_SUBJECT } from "@/lib/exam/scoring";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  createServiceClient: vi.fn(),
  evaluateBadges: vi.fn(),
  recordActivity: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
  createServiceClient: mocks.createServiceClient,
}));
vi.mock("@/lib/badges", () => ({ evaluateBadges: mocks.evaluateBadges }));
vi.mock("@/lib/activities", () => ({ recordActivity: mocks.recordActivity }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import { startExam, submitExam } from "@/app/actions/exam";

const subjects = EXAM_SUBJECT_SLUGS.map((slug, i) => ({ id: i + 1, slug, name: `Synthetic subject ${i}` }));
const questions = subjects.flatMap(s => Array.from({length: QUESTIONS_PER_SUBJECT}, (_, i) => ({
  id: (s.id - 1) * QUESTIONS_PER_SUBJECT + i + 1,
  subject_id: s.id,
  stem: "Synthetic question",
  choice_a: "A", choice_b: "B", choice_c: "C", choice_d: "D",
  correct: "A",
})));
const ids = questions.map(q => q.id);
const answers = Object.fromEntries(ids.map(id => [id, "A" as const]));
const mockUser = { id: "synthetic-user" };
const attemptId = "synthetic-attempt";

function chain(result: unknown) {
  const q = {
    select: vi.fn(), eq: vi.fn(), in: vi.fn(), is: vi.fn(),
    order: vi.fn(), limit: vi.fn(), insert: vi.fn(), update: vi.fn(),
    single: vi.fn().mockResolvedValue(result), maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(result).then(resolve, reject),
  };
  for (const fn of [q.select,q.eq,q.in,q.is,q.order,q.limit,q.insert,q.update]) fn.mockReturnValue(q);
  return q;
}
const ok = (data: unknown) => ({ data, error: null });
function setupStart(short = false) {
  const insert = chain(ok({ id: attemptId }));
  const from = vi.fn().mockReturnValueOnce(chain(ok(subjects))).mockReturnValue(insert);
  const serviceFrom = vi.fn();
  for (const s of subjects) {
    const pool = questions.filter(q=>q.subject_id===s.id);
    serviceFrom.mockReturnValueOnce(chain(ok(short && s.id === 1 ? pool.slice(1) : pool)));
  }
  mocks.createClient.mockResolvedValue({ auth:{ getUser:async()=>ok({user:mockUser}) }, from });
  mocks.createServiceClient.mockReturnValue({ from: serviceFrom });
  return { insert, serviceFrom };
}
function setupSubmit(savedIds=ids, rows=questions, saveResult: unknown=ok({id:attemptId})) {
  const attempt = chain(ok({ id:attemptId, user_id:mockUser.id, finished_at:null, answers:{question_ids:savedIds} }));
  const update = chain(saveResult);
  const from = vi.fn().mockReturnValueOnce(attempt).mockReturnValueOnce(chain(ok(subjects))).mockReturnValue(update);
  mocks.createClient.mockResolvedValue({ auth:{ getUser:async()=>ok({user:mockUser}) }, from });
  mocks.createServiceClient.mockReturnValue({ from:vi.fn().mockReturnValue(chain(ok(rows))) });
  return { update };
}

beforeEach(() => { vi.resetAllMocks(); });
describe("mock exam server actions — synthetic fixtures", () => {
  it("does not persist a shortened question pool", async () => {
    const {insert}=setupStart(true);
    expect(await startExam()).toEqual({ok:false,error:"exam_unavailable"});
    expect(insert.insert).not.toHaveBeenCalled();
  });
  it("persists a complete unique question sequence without exposing answer keys", async () => {
    const {insert}=setupStart();
    const r=await startExam();
    expect(r.ok).toBe(true);
    if(!r.ok) throw Error("expected a complete mock");
    expect(r.questions).toHaveLength(100);
    expect(new Set(r.questions.map(q=>q.id)).size).toBe(100);
    expect(r.questions.every(q=>!("correct" in q))).toBe(true);
    expect(insert.insert).toHaveBeenCalledTimes(1);
  });
  it("does not consult questions or finish an incomplete saved attempt", async () => {
    const {update}=setupSubmit([1]);
    expect(await submitExam({attemptId,answers:{1:"A"}})).toEqual({ok:false,error:"exam_incomplete"});
    expect(mocks.createServiceClient).not.toHaveBeenCalled();
    expect(update.update).not.toHaveBeenCalled();
  });
  it("rejects missing rows and invalid answer ids without writing", async () => {
    let q=setupSubmit(ids,questions.slice(0,-1));
    expect((await submitExam({attemptId,answers})).ok).toBe(false);
    expect(q.update.update).not.toHaveBeenCalled();
    vi.resetAllMocks();
    q=setupSubmit();
    expect((await submitExam({attemptId,answers:{101:"A"}})).ok).toBe(false);
    expect(q.update.update).not.toHaveBeenCalled();
  });
  it("does not award badges or record activity without confirmed persistence", async () => {
    setupSubmit(ids,questions,{data:null,error:{message:"Synthetic failure"}});
    expect(await submitExam({attemptId,answers})).toEqual({ok:false,error:"exam_not_saved"});
    expect(mocks.evaluateBadges).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });
  it("updates only the current user's unfinished attempt, then awards confirmed pass", async () => {
    const {update}=setupSubmit();
    expect(await submitExam({attemptId,answers})).toEqual({ok:true,passed:true,attemptId});
    expect(update.eq).toHaveBeenCalledWith("user_id",mockUser.id);
    expect(update.is).toHaveBeenCalledWith("finished_at",null);
    expect(mocks.evaluateBadges).toHaveBeenCalledTimes(1);
    expect(mocks.recordActivity).toHaveBeenCalledTimes(1);
  });
});
