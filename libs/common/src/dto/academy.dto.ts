import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * BE-85 (SOT-11): sotuvchilar akademiyasi. Kurs va darslarni (video) admin kiritadi, sotuvchi (AFFILIATE) darslarni
 * ko‘radi, test topshiradi; hamma dars ko‘rilgan va test chegaradan (sozlama, sukut 80%) o‘tgan bo‘lsa — belgi.
 * To‘g‘ri javoblar faqat serverda: sotuvchi javoblarida `correctIndex` yo‘q, natijada faqat ball.
 */

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export enum AcademyCourseStatus {
  DRAFT = 'DRAFT',
  PUBLISHED = 'PUBLISHED',
}

/** Sukut chegara [taklif]: test ≥ 80% (ega qarori 2026-12-22, 9-savol). `PUT /admin/settings` da o‘zgaradi. */
export const ACADEMY_DEFAULT_PASS_PERCENT = 80;
/** Bir kurs bo‘yicha sutkada (Toshkent vaqti) urinishlar [taklif]; 0 — cheksiz. `PUT /admin/settings` da o‘zgaradi. */
export const ACADEMY_DEFAULT_DAILY_ATTEMPTS = 5;
/** Savol variantlari soni [taklif]. */
export const ACADEMY_MIN_OPTIONS = 2;
export const ACADEMY_MAX_OPTIONS = 6;
/** Kursdagi darslar va savollar chegarasi [taklif]. */
export const ACADEMY_MAX_LESSONS = 50;
export const ACADEMY_MAX_QUESTIONS = 50;

/** MinIO: tekshirilgan dars videolari (ochiq o‘qish siyosatida, kreativlar kabi). */
export const ACADEMY_VIDEO_FOLDER = 'academy';
/** Yuklash papkasi: ochiq emas, 1 kunda o‘chadi; tekshiruvdan o‘tgani `academy/` ga ko‘chiriladi (BE-08 tartibi). */
export const ACADEMY_UPLOAD_FOLDER = 'academy-uploads';
/** Yuklash kaliti: `academy-uploads/<kurs>/<uuid>.<mp4|webm>`. */
export const ACADEMY_UPLOAD_KEY =
  /^academy-uploads\/(\d{1,19})\/([0-9a-f-]{36}\.(?:mp4|webm))$/;
/** Yakuniy kalit: `academy/<kurs>/<uuid>.<mp4|webm>`. */
export const ACADEMY_VIDEO_KEY =
  /^academy\/(\d{1,19})\/([0-9a-f-]{36}\.(?:mp4|webm))$/;

/** Yuklash kalitidan yakuniy (ochiq) kalit; noto‘g‘ri kalit — null. */
export function academyKeyFromUpload(uploadKey: string): string | null {
  const match = ACADEMY_UPLOAD_KEY.exec(String(uploadKey ?? ''));
  return match ? `${ACADEMY_VIDEO_FOLDER}/${match[1]}/${match[2]}` : null;
}

export const ACADEMY_RPC = {
  /** gateway → file-service: dars videosi uchun imzolangan POST policy. */
  VIDEO_UPLOAD_POLICY: 'file.academy.upload-policy',
  /** gateway → file-service: yuklangan videoni tekshirish va `academy/` ga ko‘chirish. */
  VIDEO_VERIFY: 'file.academy.verify',
  /** gateway → file-service: videoni o‘chirish. */
  VIDEO_REMOVE: 'file.academy.remove',
  // gateway → identity (admin)
  ADMIN_COURSES: 'identity.academy.admin.courses',
  ADMIN_COURSE: 'identity.academy.admin.course',
  COURSE_CREATE: 'identity.academy.course.create',
  COURSE_UPDATE: 'identity.academy.course.update',
  COURSE_STATUS: 'identity.academy.course.status',
  COURSE_DELETE: 'identity.academy.course.delete',
  LESSON_CREATE: 'identity.academy.lesson.create',
  LESSON_UPDATE: 'identity.academy.lesson.update',
  LESSON_DELETE: 'identity.academy.lesson.delete',
  QUESTION_CREATE: 'identity.academy.question.create',
  QUESTION_UPDATE: 'identity.academy.question.update',
  QUESTION_DELETE: 'identity.academy.question.delete',
  // gateway → identity (sotuvchi)
  COURSES: 'identity.academy.courses',
  COURSE: 'identity.academy.course',
  LESSON_VIEWED: 'identity.academy.lesson.viewed',
  SUBMIT_TEST: 'identity.academy.test.submit',
  BADGES: 'identity.academy.badges',
} as const;

// ───────────── so‘rovlar ─────────────

export class CreateAcademyCourseDto {
  @ApiProperty({ example: 'Elchi’da birinchi savdo', maxLength: 200 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiPropertyOptional({
    example: 'Oqim ochish, landing va postback',
    maxLength: 5000,
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({
    example: 0,
    description: 'Ro‘yxatdagi tartib (kichigi oldin)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  position?: number;
}

export class UpdateAcademyCourseDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  position?: number;
}

export class SetAcademyCourseStatusDto {
  @ApiProperty({ enum: AcademyCourseStatus })
  @IsEnum(AcademyCourseStatus)
  status: AcademyCourseStatus;
}

export class AcademyVideoUploadRequestDto {
  @ApiProperty({
    example: 'video/mp4',
    description: 'video/mp4 yoki video/webm',
  })
  @IsString()
  @MaxLength(100)
  contentType: string;

  @ApiProperty({ example: 209715200, description: 'Fayl hajmi, bayt' })
  @IsInt()
  @Min(1)
  @Max(4 * 1024 * 1024 * 1024)
  size: number;
}

export class CreateAcademyLessonDto {
  @ApiProperty({ example: '1-dars. Oqim nima', maxLength: 200 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiProperty({
    example: 'academy-uploads/3/7b0c3e1a-….mp4',
    description: 'Yuklash javobidagi `objectKey`',
  })
  @IsString()
  @Matches(ACADEMY_UPLOAD_KEY, { message: 'objectKey noto‘g‘ri' })
  objectKey: string;

  @ApiPropertyOptional({
    example: 420,
    description: 'Video davomiyligi, soniya (ma’lumot uchun)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24 * 3600)
  durationSec?: number;

  @ApiPropertyOptional({ example: 0, description: 'Berilmasa — oxiriga' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  position?: number;
}

export class UpdateAcademyLessonDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ example: 420 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24 * 3600)
  durationSec?: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  position?: number;
}

export class CreateAcademyQuestionDto {
  @ApiProperty({ example: 'Postback nima uchun kerak?', maxLength: 1000 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  text: string;

  @ApiProperty({
    type: [String],
    example: ['Lid holatini trekerga yuborish', 'Mahsulot rasmini yuklash'],
    minItems: ACADEMY_MIN_OPTIONS,
    maxItems: ACADEMY_MAX_OPTIONS,
  })
  @IsArray()
  @ArrayMinSize(ACADEMY_MIN_OPTIONS)
  @ArrayMaxSize(ACADEMY_MAX_OPTIONS)
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((v) => (typeof v === 'string' ? v.trim() : v))
      : value,
  )
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(300, { each: true })
  options: string[];

  @ApiProperty({
    example: 0,
    description:
      'To‘g‘ri variant indeksi (0 dan). Sotuvchiga hech qachon yuborilmaydi',
  })
  @IsInt()
  @Min(0)
  @Max(ACADEMY_MAX_OPTIONS - 1)
  correctIndex: number;

  @ApiPropertyOptional({ example: 0, description: 'Berilmasa — oxiriga' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  position?: number;
}

export class UpdateAcademyQuestionDto {
  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  text?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(ACADEMY_MIN_OPTIONS)
  @ArrayMaxSize(ACADEMY_MAX_OPTIONS)
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((v) => (typeof v === 'string' ? v.trim() : v))
      : value,
  )
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(300, { each: true })
  options?: string[];

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(ACADEMY_MAX_OPTIONS - 1)
  correctIndex?: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  position?: number;
}

export class AcademyAnswerDto {
  @ApiProperty({ example: '12' })
  @IsString()
  @Matches(/^[1-9]\d{0,18}$/)
  questionId: string;

  @ApiProperty({ example: 0, description: 'Tanlangan variant indeksi (0 dan)' })
  @IsInt()
  @Min(0)
  @Max(ACADEMY_MAX_OPTIONS - 1)
  optionIndex: number;
}

export class SubmitAcademyTestDto {
  @ApiProperty({
    type: [AcademyAnswerDto],
    description:
      'Har savolga bitta javob. Javobsiz savol — noto‘g‘ri hisoblanadi',
  })
  @IsArray()
  @ArrayMaxSize(ACADEMY_MAX_QUESTIONS)
  @ValidateNested({ each: true })
  @Type(() => AcademyAnswerDto)
  answers: AcademyAnswerDto[];
}

// ───────────── javoblar ─────────────

export class AcademyLessonAdminDto {
  @ApiProperty({ example: '7' }) id: string;
  @ApiProperty({ example: '1-dars. Oqim nima' }) title: string;
  @ApiProperty({ example: '' }) description: string;
  @ApiProperty({
    example:
      'https://api.elchimarket.uz/media/marketplace-media/academy/3/….mp4',
  })
  videoUrl: string;
  @ApiProperty({ example: 'video/mp4' }) mimeType: string;
  @ApiProperty({ example: 209715200 }) size: number;
  @ApiProperty({ nullable: true, type: Number, example: 420 })
  durationSec: number | null;
  @ApiProperty({ example: 0 }) position: number;
}

export class AcademyQuestionAdminDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty() text: string;
  @ApiProperty({ type: [String] }) options: string[];
  @ApiProperty({ example: 0 }) correctIndex: number;
  @ApiProperty({ example: 0 }) position: number;
}

export class AcademyCourseAdminSummaryDto {
  @ApiProperty({ example: '3' }) id: string;
  @ApiProperty() title: string;
  @ApiProperty() description: string;
  @ApiProperty({ enum: AcademyCourseStatus }) status: AcademyCourseStatus;
  @ApiProperty({ example: 0 }) position: number;
  @ApiProperty({ example: 4 }) lessonCount: number;
  @ApiProperty({ example: 10 }) questionCount: number;
  @ApiProperty({ example: 37, description: 'Belgi olgan sotuvchilar' })
  badgeCount: number;
  @ApiProperty({ nullable: true, type: Date }) publishedAt: Date | null;
  @ApiProperty() updatedAt: Date;
}

export class AcademyCourseAdminDto extends AcademyCourseAdminSummaryDto {
  @ApiProperty({ type: [AcademyLessonAdminDto] })
  lessons: AcademyLessonAdminDto[];
  @ApiProperty({ type: [AcademyQuestionAdminDto] })
  questions: AcademyQuestionAdminDto[];
}

export class AcademyBadgeDto {
  @ApiProperty({ example: '3' }) courseId: string;
  @ApiProperty() courseTitle: string;
  @ApiProperty({ example: 90, description: 'Belgi bergan urinish bali, %' })
  scorePercent: number;
  @ApiProperty() awardedAt: Date;
}

export class AcademyProgressDto {
  @ApiProperty({ example: 4 }) lessonsTotal: number;
  @ApiProperty({ example: 2 }) lessonsViewed: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    example: 70,
    description: 'Eng yaxshi test bali, %',
  })
  bestScorePercent: number | null;
  @ApiProperty({
    example: false,
    description: 'Test chegaradan o‘tgan (biror urinishda)',
  })
  testPassed: boolean;
  @ApiProperty({ example: 80, description: 'Joriy chegara, %' })
  passPercent: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    example: 3,
    description: 'Bugun qolgan urinishlar; null — cheksiz',
  })
  attemptsLeftToday: number | null;
  @ApiProperty({ nullable: true, type: AcademyBadgeDto })
  badge: AcademyBadgeDto | null;
}

export class AcademyCourseSummaryDto {
  @ApiProperty({ example: '3' }) id: string;
  @ApiProperty() title: string;
  @ApiProperty() description: string;
  @ApiProperty({ example: 10 }) questionCount: number;
  @ApiProperty({ type: AcademyProgressDto }) progress: AcademyProgressDto;
}

export class AcademyLessonDto {
  @ApiProperty({ example: '7' }) id: string;
  @ApiProperty() title: string;
  @ApiProperty() description: string;
  @ApiProperty() videoUrl: string;
  @ApiProperty({ example: 'video/mp4' }) mimeType: string;
  @ApiProperty({ nullable: true, type: Number }) durationSec: number | null;
  @ApiProperty({ example: 0 }) position: number;
  @ApiProperty({ example: false }) viewed: boolean;
}

/** Sotuvchiga savol — to‘g‘ri javobsiz. */
export class AcademyQuestionDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty() text: string;
  @ApiProperty({ type: [String] }) options: string[];
}

export class AcademyCourseDto extends AcademyCourseSummaryDto {
  @ApiProperty({ type: [AcademyLessonDto] }) lessons: AcademyLessonDto[];
  @ApiProperty({ type: [AcademyQuestionDto] }) questions: AcademyQuestionDto[];
}

export class AcademyAttemptResultDto {
  @ApiProperty({ example: '55' }) attemptId: string;
  @ApiProperty({ example: 8 }) correct: number;
  @ApiProperty({ example: 10 }) total: number;
  @ApiProperty({ example: 80 }) scorePercent: number;
  @ApiProperty({ example: 80 }) passPercent: number;
  @ApiProperty({ example: true }) passed: boolean;
  @ApiProperty({
    example: true,
    description: 'Shu urinish bilan belgi berildi',
  })
  badgeAwarded: boolean;
  @ApiProperty({ type: AcademyProgressDto }) progress: AcademyProgressDto;
}

export class AcademyLessonViewedDto {
  @ApiProperty({ example: '7' }) lessonId: string;
  @ApiProperty({
    example: true,
    description: 'Shu belgi bilan belgi (badge) berildi',
  })
  badgeAwarded: boolean;
  @ApiProperty({ type: AcademyProgressDto }) progress: AcademyProgressDto;
}

export class AcademyDeletedDto {
  @ApiProperty({ example: '7' }) id: string;
}

/** file-service tekshiruvi natijasi: video `academy/` ga ko‘chirilgan. */
export interface VerifiedAcademyVideo {
  objectKey: string;
  url: string;
  mimeType: string;
  size: number;
}

export enum AcademyErrorCode {
  /** Bugungi urinishlar tugadi — 429. */
  ACADEMY_ATTEMPTS_EXHAUSTED = 'ACADEMY_ATTEMPTS_EXHAUSTED',
  /** E’lon qilish uchun kamida bitta dars va bitta savol kerak — 409. */
  ACADEMY_COURSE_INCOMPLETE = 'ACADEMY_COURSE_INCOMPLETE',
}
