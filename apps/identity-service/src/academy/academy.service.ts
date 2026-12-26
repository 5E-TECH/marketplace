import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  ACADEMY_DEFAULT_DAILY_ATTEMPTS,
  ACADEMY_DEFAULT_PASS_PERCENT,
  ACADEMY_MAX_LESSONS,
  ACADEMY_MAX_QUESTIONS,
  ACADEMY_VIDEO_KEY,
  AcademyAnswerDto,
  AcademyAttemptResultDto,
  AcademyBadgeDto,
  AcademyCourseAdminDto,
  AcademyCourseAdminSummaryDto,
  AcademyCourseDto,
  AcademyCourseStatus,
  AcademyCourseSummaryDto,
  AcademyErrorCode,
  AcademyLessonAdminDto,
  AcademyLessonViewedDto,
  AcademyProgressDto,
  AcademyQuestionAdminDto,
  CreateAcademyCourseDto,
  CreateAcademyLessonDto,
  CreateAcademyQuestionDto,
  returningRows,
  UpdateAcademyCourseDto,
  UpdateAcademyLessonDto,
  UpdateAcademyQuestionDto,
  VerifiedAcademyVideo,
} from '@app/common';

const ID = /^[1-9]\d{0,18}$/;
/** Kunlik urinishlar sanog‘i — Toshkent kuni (ADMIN_TZ.md). */
const TZ = 'Asia/Tashkent';

interface Settings {
  passPercent: number;
  dailyAttempts: number;
}

interface CourseRow {
  id: string;
  title: string;
  description: string;
  status: AcademyCourseStatus;
  position: number;
  publishedAt: Date | null;
  updatedAt: Date;
  lessonCount: number;
  questionCount: number;
  badgeCount: number;
}

interface LessonRow {
  id: string;
  courseId: string;
  title: string;
  description: string;
  videoKey: string;
  videoUrl: string;
  mimeType: string;
  size: string;
  durationSec: number | null;
  position: number;
}

interface QuestionRow {
  id: string;
  text: string;
  options: string[];
  correctIndex: number;
  position: number;
}

const COURSE_SELECT = `
  SELECT c.id::text AS id, c.title, c.description, c.status, c.position,
         c.published_at AS "publishedAt", c.updated_at AS "updatedAt",
         (SELECT count(*)::int FROM identity.academy_lesson l
           WHERE l.course_id = c.id AND l.deleted_at IS NULL) AS "lessonCount",
         (SELECT count(*)::int FROM identity.academy_question qn
           WHERE qn.course_id = c.id AND qn.deleted_at IS NULL) AS "questionCount",
         (SELECT count(*)::int FROM identity.academy_badge b
           WHERE b.course_id = c.id) AS "badgeCount"
    FROM identity.academy_course c`;

const LESSON_SELECT = `
  SELECT id::text AS id, course_id::text AS "courseId", title, description, video_key AS "videoKey",
         video_url AS "videoUrl", mime_type AS "mimeType", size::text AS size,
         duration_sec AS "durationSec", position
    FROM identity.academy_lesson`;

const QUESTION_SELECT = `
  SELECT id::text AS id, text, options, correct_index AS "correctIndex", position
    FROM identity.academy_question`;

/**
 * BE-85 (SOT-11): sotuvchilar akademiyasi [taklif: identity-service da — sotuvchi (AFFILIATE) hisobi, rollar va
 * platforma sozlamalari shu yerda]. Admin kurs, dars (video — BE-08 yuklash mexanizmi, gateway orqali) va savollarni
 * yuritadi; sotuvchi faqat e’lon qilingan kursni ko‘radi. Test javoblari shu yerda tekshiriladi: to‘g‘ri javob
 * (`correct_index`) sotuvchi javoblariga hech qachon chiqmaydi. Belgi — hamma (o‘chirilmagan) dars ko‘rilgan va biror
 * urinish chegaradan (sozlama, sukut 80%) o‘tgan bo‘lsa; qaysi biri oxirida bajarilsa, o‘shanda beriladi. Berilgan
 * belgi keyin kurs o‘zgarsa ham saqlanadi [taklif].
 */
@Injectable()
export class AcademyService {
  constructor(private readonly db: DataSource) {}

  // ───────────── admin ─────────────

  async adminCourses(): Promise<AcademyCourseAdminSummaryDto[]> {
    const rows = (await this.db.query(
      `${COURSE_SELECT} WHERE c.deleted_at IS NULL ORDER BY c.position, c.id`,
    )) as CourseRow[];
    return rows.map((row) => this.courseSummary(row));
  }

  async adminCourse(courseId: string): Promise<AcademyCourseAdminDto> {
    const course = await this.courseOr404(this.db.manager, courseId);
    const [lessons, questions] = await Promise.all([
      this.lessons(this.db.manager, courseId),
      this.questions(this.db.manager, courseId),
    ]);
    return {
      ...this.courseSummary(course),
      lessons: lessons.map((l) => this.lessonAdmin(l)),
      questions: questions.map((q) => this.questionAdmin(q)),
    };
  }

  async createCourse(
    actorId: string,
    dto: CreateAcademyCourseDto,
    ip?: string,
  ): Promise<AcademyCourseAdminDto> {
    const title = this.requiredText(dto?.title, 200, 'Kurs nomi');
    const description = this.optionalText(dto?.description, 5000) ?? '';
    const id = await this.db.transaction(async (m) => {
      const [row] = (await m.query(
        `INSERT INTO identity.academy_course (title, description, position, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $4) RETURNING id::text AS id`,
        [title, description, this.position(dto?.position) ?? 0, actorId],
      )) as Array<{ id: string }>;
      await this.audit(m, actorId, 'academy.course.create', row.id, {
        title,
        ip: ip ?? null,
      });
      return row.id;
    });
    return this.adminCourse(id);
  }

  async updateCourse(
    actorId: string,
    courseId: string,
    dto: UpdateAcademyCourseDto,
    ip?: string,
  ): Promise<AcademyCourseAdminDto> {
    const title =
      dto?.title === undefined
        ? undefined
        : this.requiredText(dto.title, 200, 'Kurs nomi');
    const description = this.optionalText(dto?.description, 5000);
    const position = this.position(dto?.position);
    await this.db.transaction(async (m) => {
      const before = await this.courseOr404(m, courseId, true);
      await m.query(
        `UPDATE identity.academy_course
            SET title = COALESCE($2, title), description = COALESCE($3, description),
                position = COALESCE($4, position), updated_by = $5, updated_at = now()
          WHERE id = $1`,
        [
          courseId,
          title ?? null,
          description ?? null,
          position ?? null,
          actorId,
        ],
      );
      await this.audit(m, actorId, 'academy.course.update', courseId, {
        before: { title: before.title, position: before.position },
        after: {
          title: title ?? before.title,
          position: position ?? before.position,
        },
        descriptionChanged: description !== undefined,
        ip: ip ?? null,
      });
    });
    return this.adminCourse(courseId);
  }

  /** E’lon (PUBLISHED) yoki qoralama (DRAFT). E’lon uchun kamida bitta dars va bitta savol — aks holda 409. */
  async setStatus(
    actorId: string,
    courseId: string,
    status: AcademyCourseStatus,
    ip?: string,
  ): Promise<AcademyCourseAdminDto> {
    if (!Object.values(AcademyCourseStatus).includes(status))
      throw new BadRequestException('Kurs holati noto‘g‘ri');
    await this.db.transaction(async (m) => {
      const course = await this.courseOr404(m, courseId, true);
      if (course.status === status) return;
      if (status === AcademyCourseStatus.PUBLISHED) {
        const [counts] = (await m.query(
          `SELECT (SELECT count(*)::int FROM identity.academy_lesson
                    WHERE course_id = $1 AND deleted_at IS NULL) AS lessons,
                  (SELECT count(*)::int FROM identity.academy_question
                    WHERE course_id = $1 AND deleted_at IS NULL) AS questions`,
          [courseId],
        )) as Array<{ lessons: number; questions: number }>;
        if (!counts.lessons || !counts.questions)
          throw new ConflictException({
            message:
              'E’lon qilish uchun kursda kamida bitta dars va bitta test savoli bo‘lishi kerak',
            errorCode: AcademyErrorCode.ACADEMY_COURSE_INCOMPLETE,
          });
      }
      await m.query(
        `UPDATE identity.academy_course
            SET status = $2::varchar, updated_by = $3, updated_at = now(),
                published_at = CASE WHEN $2::varchar = 'PUBLISHED' THEN now() ELSE published_at END
          WHERE id = $1`,
        [courseId, status, actorId],
      );
      await this.audit(m, actorId, 'academy.course.status', courseId, {
        from: course.status,
        to: status,
        ip: ip ?? null,
      });
    });
    return this.adminCourse(courseId);
  }

  /** Yumshoq o‘chirish: belgilar va urinishlar saqlanadi. Javobda — o‘chiriladigan video kalitlari (gateway o‘chiradi). */
  async deleteCourse(
    actorId: string,
    courseId: string,
    ip?: string,
  ): Promise<{ id: string; videoKeys: string[] }> {
    return this.db.transaction(async (m) => {
      const course = await this.courseOr404(m, courseId, true);
      const lessons = returningRows<{ videoKey: string }>(
        await m.query(
          `UPDATE identity.academy_lesson SET deleted_at = now(), updated_at = now()
            WHERE course_id = $1 AND deleted_at IS NULL
            RETURNING video_key AS "videoKey"`,
          [courseId],
        ),
      );
      await m.query(
        `UPDATE identity.academy_question SET deleted_at = now(), updated_at = now()
          WHERE course_id = $1 AND deleted_at IS NULL`,
        [courseId],
      );
      await m.query(
        `UPDATE identity.academy_course
            SET deleted_at = now(), status = 'DRAFT', updated_by = $2, updated_at = now()
          WHERE id = $1`,
        [courseId, actorId],
      );
      await this.audit(m, actorId, 'academy.course.delete', courseId, {
        title: course.title,
        lessons: lessons.length,
        ip: ip ?? null,
      });
      return { id: courseId, videoKeys: lessons.map((l) => l.videoKey) };
    });
  }

  /**
   * Tekshirilgan video bilan dars. Takroriy tasdiq (oldingi javob yetib kelmagan) — o‘sha dars (`video_key` noyob).
   * Video boshqa kursniki bo‘lsa — 400; kurs topilmasa — 404; chegara — 409 (gateway faylni o‘chiradi).
   */
  async createLesson(
    actorId: string,
    courseId: string,
    dto: CreateAcademyLessonDto,
    file: VerifiedAcademyVideo,
    ip?: string,
  ): Promise<AcademyLessonAdminDto> {
    const title = this.requiredText(dto?.title, 200, 'Dars nomi');
    const description = this.optionalText(dto?.description, 5000) ?? '';
    const key = ACADEMY_VIDEO_KEY.exec(String(file?.objectKey ?? ''));
    if (!key || key[1] !== String(courseId))
      throw new BadRequestException('Video bu kursga tegishli emas');
    const durationSec = this.duration(dto?.durationSec);
    return this.db.transaction(async (m) => {
      await this.courseOr404(m, courseId, true);
      const [existing] = (await m.query(
        `${LESSON_SELECT} WHERE video_key = $1 AND deleted_at IS NULL`,
        [file.objectKey],
      )) as LessonRow[];
      if (existing) return this.lessonAdmin(existing);
      const [{ count, maxPosition }] = (await m.query(
        `SELECT count(*)::int AS count, COALESCE(max(position), -1)::int AS "maxPosition"
           FROM identity.academy_lesson WHERE course_id = $1 AND deleted_at IS NULL`,
        [courseId],
      )) as Array<{ count: number; maxPosition: number }>;
      if (count >= ACADEMY_MAX_LESSONS)
        throw new ConflictException(
          `Bir kursga ${ACADEMY_MAX_LESSONS} tadan ortiq dars bo‘lmaydi`,
        );
      const [row] = (await m.query(
        `INSERT INTO identity.academy_lesson
           (course_id, title, description, video_key, video_url, mime_type, size, duration_sec, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id::text AS id`,
        [
          courseId,
          title,
          description,
          file.objectKey,
          file.url,
          file.mimeType,
          file.size,
          durationSec ?? null,
          this.position(dto?.position) ?? maxPosition + 1,
        ],
      )) as Array<{ id: string }>;
      await this.touch(m, courseId, actorId);
      await this.audit(m, actorId, 'academy.lesson.create', courseId, {
        lessonId: row.id,
        title,
        size: file.size,
        ip: ip ?? null,
      });
      return this.lessonAdmin(await this.lessonOr404(m, row.id));
    });
  }

  async updateLesson(
    actorId: string,
    lessonId: string,
    dto: UpdateAcademyLessonDto,
    ip?: string,
  ): Promise<AcademyLessonAdminDto> {
    const title =
      dto?.title === undefined
        ? undefined
        : this.requiredText(dto.title, 200, 'Dars nomi');
    const description = this.optionalText(dto?.description, 5000);
    const durationSec = this.duration(dto?.durationSec);
    const position = this.position(dto?.position);
    return this.db.transaction(async (m) => {
      const lesson = await this.lessonOr404(m, lessonId, true);
      await m.query(
        `UPDATE identity.academy_lesson
            SET title = COALESCE($2, title), description = COALESCE($3, description),
                duration_sec = COALESCE($4, duration_sec), position = COALESCE($5, position),
                updated_at = now()
          WHERE id = $1`,
        [
          lessonId,
          title ?? null,
          description ?? null,
          durationSec ?? null,
          position ?? null,
        ],
      );
      await this.touch(m, lesson.courseId, actorId);
      await this.audit(m, actorId, 'academy.lesson.update', lesson.courseId, {
        lessonId,
        title: title ?? lesson.title,
        ip: ip ?? null,
      });
      return this.lessonAdmin(await this.lessonOr404(m, lessonId));
    });
  }

  /** E’lon qilingan kursning oxirgi darsi o‘chirilmaydi (409) — avval qoralamaga o‘tkaziladi. */
  async deleteLesson(
    actorId: string,
    lessonId: string,
    ip?: string,
  ): Promise<{ id: string; videoKey: string }> {
    return this.db.transaction(async (m) => {
      const lesson = await this.lessonOr404(m, lessonId, true);
      await this.assertNotLast(m, lesson.courseId, 'academy_lesson', 'dars');
      await m.query(
        `UPDATE identity.academy_lesson SET deleted_at = now(), updated_at = now() WHERE id = $1`,
        [lessonId],
      );
      await this.touch(m, lesson.courseId, actorId);
      await this.audit(m, actorId, 'academy.lesson.delete', lesson.courseId, {
        lessonId,
        title: lesson.title,
        ip: ip ?? null,
      });
      return { id: lessonId, videoKey: lesson.videoKey };
    });
  }

  async createQuestion(
    actorId: string,
    courseId: string,
    dto: CreateAcademyQuestionDto,
    ip?: string,
  ): Promise<AcademyQuestionAdminDto> {
    const text = this.requiredText(dto?.text, 1000, 'Savol matni');
    const options = this.options(dto?.options);
    const correctIndex = this.correctIndex(dto?.correctIndex, options.length);
    return this.db.transaction(async (m) => {
      await this.courseOr404(m, courseId, true);
      const [{ count, maxPosition }] = (await m.query(
        `SELECT count(*)::int AS count, COALESCE(max(position), -1)::int AS "maxPosition"
           FROM identity.academy_question WHERE course_id = $1 AND deleted_at IS NULL`,
        [courseId],
      )) as Array<{ count: number; maxPosition: number }>;
      if (count >= ACADEMY_MAX_QUESTIONS)
        throw new ConflictException(
          `Bir kursga ${ACADEMY_MAX_QUESTIONS} tadan ortiq savol bo‘lmaydi`,
        );
      const [row] = (await m.query(
        `INSERT INTO identity.academy_question (course_id, text, options, correct_index, position)
         VALUES ($1, $2, $3::jsonb, $4, $5) RETURNING id::text AS id`,
        [
          courseId,
          text,
          JSON.stringify(options),
          correctIndex,
          this.position(dto?.position) ?? maxPosition + 1,
        ],
      )) as Array<{ id: string }>;
      await this.touch(m, courseId, actorId);
      await this.audit(m, actorId, 'academy.question.create', courseId, {
        questionId: row.id,
        ip: ip ?? null,
      });
      return this.questionAdmin(await this.questionOr404(m, row.id));
    });
  }

  async updateQuestion(
    actorId: string,
    questionId: string,
    dto: UpdateAcademyQuestionDto,
    ip?: string,
  ): Promise<AcademyQuestionAdminDto> {
    const text =
      dto?.text === undefined
        ? undefined
        : this.requiredText(dto.text, 1000, 'Savol matni');
    const newOptions =
      dto?.options === undefined ? undefined : this.options(dto.options);
    const position = this.position(dto?.position);
    return this.db.transaction(async (m) => {
      const question = await this.questionOr404(m, questionId, true);
      const options = newOptions ?? question.options;
      const correctIndex =
        dto?.correctIndex === undefined
          ? question.correctIndex
          : dto.correctIndex;
      this.correctIndex(correctIndex, options.length);
      await m.query(
        `UPDATE identity.academy_question
            SET text = COALESCE($2, text), options = $3::jsonb, correct_index = $4,
                position = COALESCE($5, position), updated_at = now()
          WHERE id = $1`,
        [
          questionId,
          text ?? null,
          JSON.stringify(options),
          correctIndex,
          position ?? null,
        ],
      );
      await this.touch(m, question.courseId, actorId);
      await this.audit(
        m,
        actorId,
        'academy.question.update',
        question.courseId,
        {
          questionId,
          ip: ip ?? null,
        },
      );
      return this.questionAdmin(await this.questionOr404(m, questionId));
    });
  }

  async deleteQuestion(
    actorId: string,
    questionId: string,
    ip?: string,
  ): Promise<{ id: string }> {
    return this.db.transaction(async (m) => {
      const question = await this.questionOr404(m, questionId, true);
      await this.assertNotLast(
        m,
        question.courseId,
        'academy_question',
        'savol',
      );
      await m.query(
        `UPDATE identity.academy_question SET deleted_at = now(), updated_at = now() WHERE id = $1`,
        [questionId],
      );
      await this.touch(m, question.courseId, actorId);
      await this.audit(
        m,
        actorId,
        'academy.question.delete',
        question.courseId,
        {
          questionId,
          ip: ip ?? null,
        },
      );
      return { id: questionId };
    });
  }

  // ───────────── sotuvchi ─────────────

  /** Faqat e’lon qilingan kurslar, har biri o‘z progressi bilan. */
  async courses(userId: string): Promise<AcademyCourseSummaryDto[]> {
    const settings = await this.settings(this.db.manager);
    const rows = (await this.db.query(
      `${COURSE_SELECT} WHERE c.deleted_at IS NULL AND c.status = 'PUBLISHED' ORDER BY c.position, c.id`,
    )) as CourseRow[];
    return Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        questionCount: row.questionCount,
        progress: await this.progress(
          this.db.manager,
          userId,
          row.id,
          settings,
        ),
      })),
    );
  }

  /** Kurs: darslar (ko‘rilganmi) va savollar — to‘g‘ri javobsiz. Qoralama yoki o‘chirilgan — 404. */
  async course(userId: string, courseId: string): Promise<AcademyCourseDto> {
    const course = await this.publishedCourseOr404(this.db.manager, courseId);
    const settings = await this.settings(this.db.manager);
    const [lessons, questions, viewed, progress] = await Promise.all([
      this.lessons(this.db.manager, courseId),
      this.questions(this.db.manager, courseId),
      this.viewedLessonIds(this.db.manager, userId, courseId),
      this.progress(this.db.manager, userId, courseId, settings),
    ]);
    return {
      id: course.id,
      title: course.title,
      description: course.description,
      questionCount: course.questionCount,
      progress,
      lessons: lessons.map((l) => ({
        id: l.id,
        title: l.title,
        description: l.description,
        videoUrl: l.videoUrl,
        mimeType: l.mimeType,
        durationSec: l.durationSec,
        position: l.position,
        viewed: viewed.has(l.id),
      })),
      // to‘g‘ri javob (`correctIndex`) mijozga yuborilmaydi (qabul 2)
      questions: questions.map((q) => ({
        id: q.id,
        text: q.text,
        options: q.options,
      })),
    };
  }

  /** «Dars ko‘rildi» — takrorlansa ham xavfsiz. Oxirgi dars va o‘tgan test bo‘lsa — belgi shu yerda beriladi. */
  async lessonViewed(
    userId: string,
    lessonId: string,
  ): Promise<AcademyLessonViewedDto> {
    this.assertId(userId, 'Foydalanuvchi');
    this.assertId(lessonId, 'Dars');
    return this.db.transaction(async (m) => {
      const [lesson] = (await m.query(
        `SELECT l.id::text AS id, l.course_id::text AS "courseId"
           FROM identity.academy_lesson l
           JOIN identity.academy_course c ON c.id = l.course_id
          WHERE l.id = $1 AND l.deleted_at IS NULL AND c.deleted_at IS NULL AND c.status = 'PUBLISHED'`,
        [lessonId],
      )) as Array<{ id: string; courseId: string }>;
      if (!lesson) throw new NotFoundException('Dars topilmadi');
      await m.query(
        `INSERT INTO identity.academy_lesson_view (user_id, lesson_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [userId, lessonId],
      );
      const badgeAwarded = await this.maybeAward(m, userId, lesson.courseId);
      return {
        lessonId,
        badgeAwarded,
        progress: await this.progress(
          m,
          userId,
          lesson.courseId,
          await this.settings(m),
        ),
      };
    });
  }

  /**
   * Test topshirish (qabul 2): javoblar shu yerda tekshiriladi. Javob berilmagan savol — noto‘g‘ri. Natijada faqat
   * ball (qaysi savol xato — aytilmaydi [taklif], aks holda to‘g‘ri javoblar urinishlar bilan topiladi). Kunlik
   * chegara tugasa — 429 `ACADEMY_ATTEMPTS_EXHAUSTED`. O‘tdi va hamma dars ko‘rilgan — belgi (TC1); o‘tmadi — belgi
   * yo‘q, qayta urinish mumkin (TC2).
   */
  async submitTest(
    userId: string,
    courseId: string,
    answers: AcademyAnswerDto[],
  ): Promise<AcademyAttemptResultDto> {
    this.assertId(userId, 'Foydalanuvchi');
    if (!Array.isArray(answers))
      throw new BadRequestException('Javoblar ro‘yxati kerak');
    return this.db.transaction(async (m) => {
      await this.publishedCourseOr404(m, courseId);
      // bir sotuvchining bir kurs bo‘yicha parallel urinishlari ketma-ket — kunlik chegara aniq sanalsin
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `identity.academy_attempt:${userId}:${courseId}`,
      ]);
      const settings = await this.settings(m);
      const usedToday = await this.attemptsToday(m, userId, courseId);
      if (settings.dailyAttempts > 0 && usedToday >= settings.dailyAttempts)
        throw new HttpException(
          {
            message: `Bugungi urinishlar tugadi (kuniga ${settings.dailyAttempts} ta). Ertaga qayta urinib ko‘ring`,
            errorCode: AcademyErrorCode.ACADEMY_ATTEMPTS_EXHAUSTED,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      const questions = await this.questions(m, courseId);
      if (!questions.length)
        throw new ConflictException('Kursda test savollari yo‘q');
      const byId = new Map(questions.map((q) => [q.id, q]));
      const chosen = new Map<string, number>();
      for (const answer of answers) {
        const questionId = String(answer?.questionId ?? '');
        const question = byId.get(questionId);
        if (!question)
          throw new BadRequestException(
            `Savol bu kursga tegishli emas: ${questionId || '—'}`,
          );
        if (chosen.has(questionId))
          throw new BadRequestException(
            `Bir savolga bitta javob: ${questionId}`,
          );
        const optionIndex = Number(answer?.optionIndex);
        if (
          !Number.isInteger(optionIndex) ||
          optionIndex < 0 ||
          optionIndex >= question.options.length
        )
          throw new BadRequestException(
            `Variant noto‘g‘ri (savol ${questionId})`,
          );
        chosen.set(questionId, optionIndex);
      }
      const total = questions.length;
      const correct = questions.filter(
        (q) => chosen.get(q.id) === q.correctIndex,
      ).length;
      const scorePercent = Math.floor((correct * 10000) / total) / 100;
      const passed = scorePercent >= settings.passPercent;
      const [attempt] = (await m.query(
        `INSERT INTO identity.academy_attempt
           (user_id, course_id, answers, correct, total, score_percent, pass_percent, passed)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8) RETURNING id::text AS id`,
        [
          userId,
          courseId,
          JSON.stringify(
            [...chosen].map(([questionId, optionIndex]) => ({
              questionId,
              optionIndex,
            })),
          ),
          correct,
          total,
          scorePercent,
          settings.passPercent,
          passed,
        ],
      )) as Array<{ id: string }>;
      const badgeAwarded = passed
        ? await this.maybeAward(m, userId, courseId)
        : false;
      return {
        attemptId: attempt.id,
        correct,
        total,
        scorePercent,
        passPercent: settings.passPercent,
        passed,
        badgeAwarded,
        progress: await this.progress(m, userId, courseId, settings),
      };
    });
  }

  async badges(userId: string): Promise<AcademyBadgeDto[]> {
    this.assertId(userId, 'Foydalanuvchi');
    const rows = (await this.db.query(
      `SELECT b.course_id::text AS "courseId", c.title AS "courseTitle",
              b.score_percent AS "scorePercent", b.awarded_at AS "awardedAt"
         FROM identity.academy_badge b
         JOIN identity.academy_course c ON c.id = b.course_id
        WHERE b.user_id = $1
        ORDER BY b.awarded_at DESC, b.course_id`,
      [userId],
    )) as AcademyBadgeDto[];
    return rows.map((r) => ({ ...r, scorePercent: Number(r.scorePercent) }));
  }

  // ───────────── ichki ─────────────

  /**
   * Belgi sharti: hamma o‘chirilmagan dars ko‘rilgan va biror urinish o‘tgan (o‘sha paytdagi chegara bilan). Belgi
   * eng yuqori balli o‘tgan urinishga bog‘lanadi. Allaqachon bor — false.
   */
  private async maybeAward(
    m: EntityManager,
    userId: string,
    courseId: string,
  ): Promise<boolean> {
    const [state] = (await m.query(
      `SELECT
         (SELECT count(*)::int FROM identity.academy_lesson l
           WHERE l.course_id = $2 AND l.deleted_at IS NULL) AS total,
         (SELECT count(*)::int FROM identity.academy_lesson l
            JOIN identity.academy_lesson_view v ON v.lesson_id = l.id AND v.user_id = $1
           WHERE l.course_id = $2 AND l.deleted_at IS NULL) AS viewed,
         EXISTS (SELECT 1 FROM identity.academy_badge
                  WHERE user_id = $1 AND course_id = $2) AS "hasBadge"`,
      [userId, courseId],
    )) as Array<{ total: number; viewed: number; hasBadge: boolean }>;
    if (state.hasBadge || !state.total || state.viewed < state.total)
      return false;
    const inserted = (await m.query(
      `INSERT INTO identity.academy_badge (user_id, course_id, attempt_id, score_percent)
       SELECT $1, $2, a.id, a.score_percent
         FROM identity.academy_attempt a
        WHERE a.user_id = $1 AND a.course_id = $2 AND a.passed
        ORDER BY a.score_percent DESC, a.id
        LIMIT 1
       ON CONFLICT DO NOTHING
       RETURNING course_id`,
      [userId, courseId],
    )) as unknown[];
    return inserted.length > 0;
  }

  private async progress(
    m: EntityManager,
    userId: string,
    courseId: string,
    settings: Settings,
  ): Promise<AcademyProgressDto> {
    const [row] = (await m.query(
      `SELECT
         (SELECT count(*)::int FROM identity.academy_lesson l
           WHERE l.course_id = $2 AND l.deleted_at IS NULL) AS "lessonsTotal",
         (SELECT count(*)::int FROM identity.academy_lesson l
            JOIN identity.academy_lesson_view v ON v.lesson_id = l.id AND v.user_id = $1
           WHERE l.course_id = $2 AND l.deleted_at IS NULL) AS "lessonsViewed",
         (SELECT max(score_percent) FROM identity.academy_attempt
           WHERE user_id = $1 AND course_id = $2) AS "bestScore",
         EXISTS (SELECT 1 FROM identity.academy_attempt
                  WHERE user_id = $1 AND course_id = $2 AND passed) AS "testPassed"`,
      [userId, courseId],
    )) as Array<{
      lessonsTotal: number;
      lessonsViewed: number;
      bestScore: string | null;
      testPassed: boolean;
    }>;
    const [badge] = (await m.query(
      `SELECT b.course_id::text AS "courseId", c.title AS "courseTitle",
              b.score_percent AS "scorePercent", b.awarded_at AS "awardedAt"
         FROM identity.academy_badge b
         JOIN identity.academy_course c ON c.id = b.course_id
        WHERE b.user_id = $1 AND b.course_id = $2`,
      [userId, courseId],
    )) as AcademyBadgeDto[];
    const used =
      settings.dailyAttempts > 0
        ? await this.attemptsToday(m, userId, courseId)
        : 0;
    return {
      lessonsTotal: row.lessonsTotal,
      lessonsViewed: row.lessonsViewed,
      bestScorePercent: row.bestScore === null ? null : Number(row.bestScore),
      testPassed: row.testPassed,
      passPercent: settings.passPercent,
      attemptsLeftToday:
        settings.dailyAttempts > 0
          ? Math.max(0, settings.dailyAttempts - used)
          : null,
      badge: badge
        ? { ...badge, scorePercent: Number(badge.scorePercent) }
        : null,
    };
  }

  private async attemptsToday(
    m: EntityManager,
    userId: string,
    courseId: string,
  ): Promise<number> {
    const [row] = (await m.query(
      `SELECT count(*)::int AS count FROM identity.academy_attempt
        WHERE user_id = $1 AND course_id = $2
          AND created_at >= (date_trunc('day', now() AT TIME ZONE '${TZ}') AT TIME ZONE '${TZ}')`,
      [userId, courseId],
    )) as Array<{ count: number }>;
    return row.count;
  }

  private async settings(m: EntityManager): Promise<Settings> {
    const [row] = (await m.query(
      `SELECT academy_pass_percent AS "passPercent", academy_daily_attempts AS "dailyAttempts"
         FROM identity.platform_settings WHERE id = 1`,
    )) as Array<{ passPercent: string; dailyAttempts: number }>;
    return {
      passPercent: row ? Number(row.passPercent) : ACADEMY_DEFAULT_PASS_PERCENT,
      dailyAttempts: row
        ? Number(row.dailyAttempts)
        : ACADEMY_DEFAULT_DAILY_ATTEMPTS,
    };
  }

  private async viewedLessonIds(
    m: EntityManager,
    userId: string,
    courseId: string,
  ): Promise<Set<string>> {
    const rows = (await m.query(
      `SELECT v.lesson_id::text AS id FROM identity.academy_lesson_view v
         JOIN identity.academy_lesson l ON l.id = v.lesson_id
        WHERE v.user_id = $1 AND l.course_id = $2`,
      [userId, courseId],
    )) as Array<{ id: string }>;
    return new Set(rows.map((r) => r.id));
  }

  private lessons(m: EntityManager, courseId: string): Promise<LessonRow[]> {
    return m.query(
      `${LESSON_SELECT} WHERE course_id = $1 AND deleted_at IS NULL ORDER BY position, id`,
      [courseId],
    ) as Promise<LessonRow[]>;
  }

  private questions(
    m: EntityManager,
    courseId: string,
  ): Promise<QuestionRow[]> {
    return m.query(
      `${QUESTION_SELECT} WHERE course_id = $1 AND deleted_at IS NULL ORDER BY position, id`,
      [courseId],
    ) as Promise<QuestionRow[]>;
  }

  private async courseOr404(
    m: EntityManager,
    courseId: string,
    lock = false,
  ): Promise<CourseRow> {
    this.assertId(courseId, 'Kurs');
    if (lock)
      await m.query(
        `SELECT id FROM identity.academy_course WHERE id = $1 FOR UPDATE`,
        [courseId],
      );
    const [row] = (await m.query(
      `${COURSE_SELECT} WHERE c.id = $1 AND c.deleted_at IS NULL`,
      [courseId],
    )) as CourseRow[];
    if (!row) throw new NotFoundException('Kurs topilmadi');
    return row;
  }

  private async publishedCourseOr404(
    m: EntityManager,
    courseId: string,
  ): Promise<CourseRow> {
    this.assertId(courseId, 'Kurs');
    const [row] = (await m.query(
      `${COURSE_SELECT} WHERE c.id = $1 AND c.deleted_at IS NULL AND c.status = 'PUBLISHED'`,
      [courseId],
    )) as CourseRow[];
    if (!row) throw new NotFoundException('Kurs topilmadi');
    return row;
  }

  private async lessonOr404(
    m: EntityManager,
    lessonId: string,
    lockCourse = false,
  ): Promise<LessonRow> {
    this.assertId(lessonId, 'Dars');
    const [row] = (await m.query(
      `${LESSON_SELECT} WHERE id = $1 AND deleted_at IS NULL`,
      [lessonId],
    )) as LessonRow[];
    if (!row) throw new NotFoundException('Dars topilmadi');
    if (lockCourse) await this.courseOr404(m, row.courseId, true);
    return row;
  }

  private async questionOr404(
    m: EntityManager,
    questionId: string,
    lockCourse = false,
  ): Promise<QuestionRow & { courseId: string }> {
    this.assertId(questionId, 'Savol');
    const [row] = (await m.query(
      `SELECT id::text AS id, course_id::text AS "courseId", text, options,
              correct_index AS "correctIndex", position
         FROM identity.academy_question WHERE id = $1 AND deleted_at IS NULL`,
      [questionId],
    )) as Array<QuestionRow & { courseId: string }>;
    if (!row) throw new NotFoundException('Savol topilmadi');
    if (lockCourse) await this.courseOr404(m, row.courseId, true);
    return row;
  }

  private async assertNotLast(
    m: EntityManager,
    courseId: string,
    table: 'academy_lesson' | 'academy_question',
    noun: string,
  ): Promise<void> {
    const [row] = (await m.query(
      `SELECT c.status, (SELECT count(*)::int FROM identity.${table} t
                          WHERE t.course_id = c.id AND t.deleted_at IS NULL) AS count
         FROM identity.academy_course c WHERE c.id = $1`,
      [courseId],
    )) as Array<{ status: AcademyCourseStatus; count: number }>;
    if (row?.status === AcademyCourseStatus.PUBLISHED && row.count <= 1)
      throw new ConflictException({
        message: `E’lon qilingan kursning oxirgi ${noun}i o‘chirilmaydi — avval kursni qoralamaga o‘tkazing`,
        errorCode: AcademyErrorCode.ACADEMY_COURSE_INCOMPLETE,
      });
  }

  private async touch(
    m: EntityManager,
    courseId: string,
    actorId: string,
  ): Promise<void> {
    await m.query(
      `UPDATE identity.academy_course SET updated_at = now(), updated_by = $2 WHERE id = $1`,
      [courseId, actorId],
    );
  }

  private async audit(
    m: EntityManager,
    actorId: string,
    action: string,
    courseId: string,
    meta: Record<string, unknown>,
  ): Promise<void> {
    await m.query(
      `INSERT INTO identity.activity_log (actor_id, action, entity_type, entity_id, meta)
       VALUES ($1, $2, 'AcademyCourse', $3, $4::jsonb)`,
      [actorId, action, courseId, JSON.stringify(meta)],
    );
  }

  private courseSummary(row: CourseRow): AcademyCourseAdminSummaryDto {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      status: row.status,
      position: row.position,
      lessonCount: row.lessonCount,
      questionCount: row.questionCount,
      badgeCount: row.badgeCount,
      publishedAt: row.publishedAt,
      updatedAt: row.updatedAt,
    };
  }

  private lessonAdmin(row: LessonRow): AcademyLessonAdminDto {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      videoUrl: row.videoUrl,
      mimeType: row.mimeType,
      size: Number(row.size),
      durationSec: row.durationSec,
      position: row.position,
    };
  }

  private questionAdmin(row: QuestionRow): AcademyQuestionAdminDto {
    return {
      id: row.id,
      text: row.text,
      options: row.options,
      correctIndex: row.correctIndex,
      position: row.position,
    };
  }

  private assertId(value: unknown, what: string): void {
    if (!ID.test(String(value ?? '')))
      throw new BadRequestException(`${what} ID si noto‘g‘ri`);
  }

  private requiredText(value: unknown, max: number, what: string): string {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text || text.length > max)
      throw new BadRequestException(`${what} 1–${max} belgi bo‘lishi kerak`);
    return text;
  }

  private optionalText(value: unknown, max: number): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string' || value.trim().length > max)
      throw new BadRequestException(`Tavsif ${max} belgigacha`);
    return value.trim();
  }

  private position(value: unknown): number | undefined {
    if (value === undefined || value === null) return undefined;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > 10000)
      throw new BadRequestException('Tartib raqami 0–10000');
    return n;
  }

  private duration(value: unknown): number | undefined {
    if (value === undefined || value === null) return undefined;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 24 * 3600)
      throw new BadRequestException('Davomiylik 1–86400 soniya');
    return n;
  }

  private options(value: unknown): string[] {
    if (
      !Array.isArray(value) ||
      value.length < 2 ||
      value.length > 6 ||
      value.some(
        (o) => typeof o !== 'string' || !o.trim() || o.trim().length > 300,
      )
    )
      throw new BadRequestException(
        'Variantlar 2–6 ta, har biri 1–300 belgi bo‘lishi kerak',
      );
    return (value as string[]).map((o) => o.trim());
  }

  private correctIndex(value: unknown, optionCount: number): number {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n >= optionCount)
      throw new BadRequestException(
        'To‘g‘ri javob indeksi variantlar orasida bo‘lishi kerak',
      );
    return n;
  }
}
