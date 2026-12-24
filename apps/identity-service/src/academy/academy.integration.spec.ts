import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  AcademyCourseStatus,
  AcademyErrorCode,
  VerifiedAcademyVideo,
} from '@app/common';
import { IDENTITY_DB } from '../database';
import { PlatformSettingsService } from '../settings/platform-settings.service';
import { AcademyService } from './academy.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** identity sxemasini DROP/CREATE qiladigan spec’lar bir qulf bilan ketma-ket (new-roles, remote-access bilan bir xil). */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    const e = error as HttpException;
    const body = e.getResponse() as { errorCode?: string };
    return { status: e.getStatus(), errorCode: body?.errorCode };
  }
  throw new Error('xato kutilgan edi');
}

const video = (courseId: string, n: number): VerifiedAcademyVideo => ({
  objectKey: `academy/${courseId}/00000000-0000-4000-8000-${String(n).padStart(12, '0')}.mp4`,
  url: `http://minio/b/academy/${courseId}/${n}.mp4`,
  mimeType: 'video/mp4',
  size: 1024,
});

/**
 * BE-85 (SOT-11) haqiqiy PostgreSQL da: admin kurs, dars, savol yaratadi va e’lon qiladi; sotuvchi darslarni ko‘radi,
 * test topshiradi. TC1 — hamma dars ko‘rilgan va test ≥ chegara → belgi; TC2 — o‘tmadi → belgi yo‘q, qayta urinish;
 * qabul 2 — to‘g‘ri javob sotuvchi javobida yo‘q, ball serverda. Chegara va kunlik urinishlar — platforma sozlamasi.
 * (TC3 — sotuvchiga admin yo‘li 403 — gateway `route-roles.spec.ts` da.)
 */
describeWithPostgres('BE-85 akademiya (PostgreSQL)', () => {
  let schemaLock: Client | undefined;
  let ds: DataSource;
  let academy: AcademyService;
  let settings: PlatformSettingsService;
  const ADMIN = '1';
  const SELLER = '501';
  const SELLER_2 = '502';
  let courseId: string;
  const lessonIds: string[] = [];
  const questionIds: string[] = [];

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    schemaLock = new Client({ connectionString: url });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      IDENTITY_SCHEMA_TEST_LOCK,
    ]);
    await schemaLock.query('DROP SCHEMA IF EXISTS identity CASCADE');
    await schemaLock.query('CREATE SCHEMA identity');
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'identity',
      entities: IDENTITY_DB.entities as never,
      migrations: IDENTITY_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    academy = new AcademyService(ds);
    settings = new PlatformSettingsService(ds);
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS identity CASCADE');
      await ds.destroy();
    }
    if (schemaLock) {
      await schemaLock
        .query('SELECT pg_advisory_unlock($1)', [IDENTITY_SCHEMA_TEST_LOCK])
        .catch(() => undefined);
      await schemaLock.end();
    }
  });

  it('sozlama: sukut — chegara 80%, kuniga 5 urinish; eski 3 maydonli PUT ularni o‘zgartirmaydi', async () => {
    expect(await settings.get()).toMatchObject({
      academyPassPercent: 80,
      academyDailyAttempts: 5,
    });
    await settings.update(ADMIN, {
      commissionPercent: 5,
      minimumOrderAmount: 0,
      supportPhone: '',
    });
    expect(await settings.get()).toMatchObject({
      academyPassPercent: 80,
      academyDailyAttempts: 5,
    });
  });

  it('admin: kurs (qoralama) — sotuvchiga ko‘rinmaydi; dars va savolsiz e’lon — 409', async () => {
    const course = await academy.createCourse(ADMIN, {
      title: '  Birinchi savdo ',
      description: 'Oqim va postback',
    });
    courseId = course.id;
    expect(course).toMatchObject({
      title: 'Birinchi savdo',
      status: AcademyCourseStatus.DRAFT,
      lessonCount: 0,
    });
    expect(await academy.courses(SELLER)).toEqual([]);
    expect(await errorOf(academy.course(SELLER, courseId))).toMatchObject({
      status: 404,
    });
    expect(
      await errorOf(
        academy.setStatus(ADMIN, courseId, AcademyCourseStatus.PUBLISHED),
      ),
    ).toEqual({
      status: 409,
      errorCode: AcademyErrorCode.ACADEMY_COURSE_INCOMPLETE,
    });
  });

  it('admin: ikki dars (takroriy tasdiq — o‘sha dars), boshqa kurs videosi — 400', async () => {
    const first = await academy.createLesson(
      ADMIN,
      courseId,
      { title: '1-dars', objectKey: 'x', durationSec: 60 },
      video(courseId, 1),
    );
    const again = await academy.createLesson(
      ADMIN,
      courseId,
      { title: '1-dars', objectKey: 'x' },
      video(courseId, 1),
    );
    expect(again.id).toBe(first.id);
    const second = await academy.createLesson(
      ADMIN,
      courseId,
      { title: '2-dars', objectKey: 'x' },
      video(courseId, 2),
    );
    expect(second.position).toBe(first.position + 1);
    lessonIds.push(first.id, second.id);
    expect(
      await errorOf(
        academy.createLesson(
          ADMIN,
          courseId,
          { title: 'begona', objectKey: 'x' },
          video('999', 3),
        ),
      ),
    ).toMatchObject({ status: 400 });
  });

  it('admin: savollar (to‘g‘ri javob variantlar ichida), e’lon qilish, audit', async () => {
    expect(
      await errorOf(
        academy.createQuestion(ADMIN, courseId, {
          text: 'Noto‘g‘ri',
          options: ['a', 'b'],
          correctIndex: 2,
        }),
      ),
    ).toMatchObject({ status: 400 });
    // 5 savol: to‘g‘ri javob — 0,1,2,0,1
    const correct = [0, 1, 2, 0, 1];
    for (const [i, c] of correct.entries()) {
      const q = await academy.createQuestion(ADMIN, courseId, {
        text: `Savol ${i + 1}`,
        options: ['A', 'B', 'C'],
        correctIndex: c,
      });
      questionIds.push(q.id);
    }
    const published = await academy.setStatus(
      ADMIN,
      courseId,
      AcademyCourseStatus.PUBLISHED,
    );
    expect(published).toMatchObject({
      status: AcademyCourseStatus.PUBLISHED,
      lessonCount: 2,
      questionCount: 5,
    });
    expect(published.questions[2].correctIndex).toBe(2);
    const audit = (await ds.query(
      `SELECT action FROM identity.activity_log WHERE entity_type = 'AcademyCourse' AND entity_id = $1 ORDER BY id`,
      [courseId],
    )) as Array<{ action: string }>;
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'academy.course.create',
        'academy.lesson.create',
        'academy.question.create',
        'academy.course.status',
      ]),
    );
  });

  it('qabul 2: sotuvchi kursni ko‘radi — savollarda to‘g‘ri javob yo‘q', async () => {
    const [summary] = await academy.courses(SELLER);
    expect(summary).toMatchObject({
      id: courseId,
      progress: {
        lessonsTotal: 2,
        lessonsViewed: 0,
        testPassed: false,
        passPercent: 80,
        attemptsLeftToday: 5,
        badge: null,
      },
    });
    const course = await academy.course(SELLER, courseId);
    expect(course.lessons).toHaveLength(2);
    expect(course.lessons.every((l) => l.viewed === false)).toBe(true);
    const text = JSON.stringify(course);
    expect(text).not.toContain('correctIndex');
    expect(text).not.toContain('correct_index');
    expect(Object.keys(course.questions[0]).sort()).toEqual([
      'id',
      'options',
      'text',
    ]);
  });

  it('TC2: test o‘tmadi (60% < 80%) — belgi yo‘q, qayta urinish mumkin; ball serverda', async () => {
    await academy.lessonViewed(SELLER, lessonIds[0]);
    await academy.lessonViewed(SELLER, lessonIds[1]);
    const answers = [0, 1, 2, 2, 2].map((optionIndex, i) => ({
      questionId: questionIds[i],
      optionIndex,
    }));
    const result = await academy.submitTest(SELLER, courseId, answers);
    expect(result).toMatchObject({
      correct: 3,
      total: 5,
      scorePercent: 60,
      passPercent: 80,
      passed: false,
      badgeAwarded: false,
      progress: { testPassed: false, badge: null, attemptsLeftToday: 4 },
    });
    expect(await academy.badges(SELLER)).toEqual([]);
  });

  it('noto‘g‘ri javoblar: begona savol, takroriy savol, variant chegaradan tashqari — 400', async () => {
    expect(
      await errorOf(
        academy.submitTest(SELLER, courseId, [
          { questionId: '999999', optionIndex: 0 },
        ]),
      ),
    ).toMatchObject({ status: 400 });
    expect(
      await errorOf(
        academy.submitTest(SELLER, courseId, [
          { questionId: questionIds[0], optionIndex: 0 },
          { questionId: questionIds[0], optionIndex: 1 },
        ]),
      ),
    ).toMatchObject({ status: 400 });
    expect(
      await errorOf(
        academy.submitTest(SELLER, courseId, [
          { questionId: questionIds[0], optionIndex: 5 },
        ]),
      ),
    ).toMatchObject({ status: 400 });
  });

  it('TC1 / qabul 1: hamma dars ko‘rilgan va test 80% — belgi beriladi', async () => {
    const answers = [0, 1, 2, 0, 2].map((optionIndex, i) => ({
      questionId: questionIds[i],
      optionIndex,
    }));
    const result = await academy.submitTest(SELLER, courseId, answers);
    expect(result).toMatchObject({
      correct: 4,
      scorePercent: 80,
      passed: true,
      badgeAwarded: true,
      progress: {
        lessonsViewed: 2,
        testPassed: true,
        bestScorePercent: 80,
        badge: { courseId, scorePercent: 80 },
      },
    });
    const badges = await academy.badges(SELLER);
    expect(badges).toEqual([
      expect.objectContaining({
        courseId,
        courseTitle: 'Birinchi savdo',
        scorePercent: 80,
      }),
    ]);
    // qayta o‘tish — belgi takror berilmaydi
    const again = await academy.submitTest(
      SELLER,
      courseId,
      [0, 1, 2, 0, 1].map((optionIndex, i) => ({
        questionId: questionIds[i],
        optionIndex,
      })),
    );
    expect(again).toMatchObject({ passed: true, badgeAwarded: false });
    expect(await academy.badges(SELLER)).toHaveLength(1);
  });

  it('test avval o‘tilgan, darslar keyin ko‘rilsa — belgi oxirgi «ko‘rildi» da beriladi', async () => {
    const pass = await academy.submitTest(
      SELLER_2,
      courseId,
      [0, 1, 2, 0, 1].map((optionIndex, i) => ({
        questionId: questionIds[i],
        optionIndex,
      })),
    );
    expect(pass).toMatchObject({
      scorePercent: 100,
      passed: true,
      badgeAwarded: false,
    });
    const first = await academy.lessonViewed(SELLER_2, lessonIds[0]);
    expect(first.badgeAwarded).toBe(false);
    // takroriy belgi xavfsiz
    await academy.lessonViewed(SELLER_2, lessonIds[0]);
    const last = await academy.lessonViewed(SELLER_2, lessonIds[1]);
    expect(last).toMatchObject({
      badgeAwarded: true,
      progress: { lessonsViewed: 2, badge: { scorePercent: 100 } },
    });
  });

  it('chegara sozlamada: 100% ga ko‘tarilsa 80% o‘tmaydi; kunlik urinishlar tugasa — 429', async () => {
    await settings.update(ADMIN, {
      commissionPercent: 5,
      minimumOrderAmount: 0,
      supportPhone: '',
      academyPassPercent: 100,
      academyDailyAttempts: 1,
    });
    const SELLER_3 = '503';
    const result = await academy.submitTest(
      SELLER_3,
      courseId,
      [0, 1, 2, 0, 2].map((optionIndex, i) => ({
        questionId: questionIds[i],
        optionIndex,
      })),
    );
    expect(result).toMatchObject({
      scorePercent: 80,
      passPercent: 100,
      passed: false,
      progress: { attemptsLeftToday: 0 },
    });
    expect(await errorOf(academy.submitTest(SELLER_3, courseId, []))).toEqual({
      status: 429,
      errorCode: AcademyErrorCode.ACADEMY_ATTEMPTS_EXHAUSTED,
    });
    // 0 — cheksiz
    await settings.update(ADMIN, {
      commissionPercent: 5,
      minimumOrderAmount: 0,
      supportPhone: '',
      academyDailyAttempts: 0,
    });
    const unlimited = await academy.submitTest(SELLER_3, courseId, []);
    expect(unlimited).toMatchObject({
      correct: 0,
      scorePercent: 0,
      progress: { attemptsLeftToday: null },
    });
  });

  it('e’lon qilingan kursning oxirgi savoli/darsi o‘chirilmaydi; qoralama — sotuvchiga 404, belgi saqlanadi', async () => {
    for (const id of questionIds.slice(1))
      await academy.deleteQuestion(ADMIN, id);
    expect(
      await errorOf(academy.deleteQuestion(ADMIN, questionIds[0])),
    ).toMatchObject({
      status: 409,
      errorCode: AcademyErrorCode.ACADEMY_COURSE_INCOMPLETE,
    });
    await academy.setStatus(ADMIN, courseId, AcademyCourseStatus.DRAFT);
    expect(await errorOf(academy.course(SELLER, courseId))).toMatchObject({
      status: 404,
    });
    expect(
      await errorOf(academy.lessonViewed(SELLER, lessonIds[0])),
    ).toMatchObject({ status: 404 });
    const removed = await academy.deleteLesson(ADMIN, lessonIds[1]);
    expect(removed.videoKey).toBe(video(courseId, 2).objectKey);
    const deleted = await academy.deleteCourse(ADMIN, courseId);
    expect(deleted.videoKeys).toEqual([video(courseId, 1).objectKey]);
    expect(await academy.adminCourses()).toEqual([]);
    expect(await academy.badges(SELLER)).toHaveLength(1);
  });
});
