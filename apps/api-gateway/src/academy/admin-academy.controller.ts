import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Ip,
  Logger,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  ACADEMY_RPC,
  academyKeyFromUpload,
  AcademyCourseAdminDto,
  AcademyCourseAdminSummaryDto,
  AcademyDeletedDto,
  AcademyLessonAdminDto,
  AcademyQuestionAdminDto,
  AcademyVideoUploadRequestDto,
  CreateAcademyCourseDto,
  CreateAcademyLessonDto,
  CreateAcademyQuestionDto,
  CreativeUploadPolicyDto,
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SetAcademyCourseStatusDto,
  UpdateAcademyCourseDto,
  UpdateAcademyLessonDto,
  UpdateAcademyQuestionDto,
  VerifiedAcademyVideo,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

/**
 * BE-85 (SOT-11): akademiyani admin yuritadi — kurs, dars (video), test savollari, e’lon/qoralama. Faqat ADMIN va
 * SUPERADMIN (sotuvchiga 403, TC3). Har o‘zgarish identity auditida (`academy.*`, `entityType = AcademyCourse`).
 *
 * Dars videosi BE-08 tartibida: `POST …/lessons/upload` — imzolangan POST policy, fayl to‘g‘ridan-to‘g‘ri MinIO ga;
 * `POST …/lessons` — fayl tekshiriladi, ochiq `academy/` ga ko‘chiriladi va dars yoziladi.
 */
@ApiTags('admin-academy')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.SUPERADMIN)
@Controller('admin/academy')
export class AdminAcademyController {
  private readonly logger = new Logger(AdminAcademyController.name);

  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
  ) {}

  @Get('courses')
  @ApiOperation({ summary: 'Kurslar (qoralama va e’lon qilingan)' })
  @ApiOkResponse({ type: [AcademyCourseAdminSummaryDto] })
  courses(): Promise<AcademyCourseAdminSummaryDto[]> {
    return sendRpc(this.identity, { cmd: ACADEMY_RPC.ADMIN_COURSES }, {});
  }

  @Post('courses')
  @ApiOperation({ summary: 'Kurs yaratish (qoralama)' })
  @ApiCreatedResponse({ type: AcademyCourseAdminDto })
  createCourse(
    @Body() dto: CreateAcademyCourseDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AcademyCourseAdminDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.COURSE_CREATE },
      { actorId: admin.sub, dto, ip },
    );
  }

  @Get('courses/:id')
  @ApiOperation({
    summary: 'Kurs: darslar va savollar (to‘g‘ri javob bilan)',
  })
  @ApiOkResponse({ type: AcademyCourseAdminDto })
  @ApiNotFoundResponse({ description: 'Kurs topilmadi' })
  course(
    @Param('id', ParseLeadIdPipe) courseId: string,
  ): Promise<AcademyCourseAdminDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.ADMIN_COURSE },
      { courseId },
    );
  }

  @Patch('courses/:id')
  @ApiOperation({ summary: 'Kurs nomi, tavsifi, tartibi' })
  @ApiOkResponse({ type: AcademyCourseAdminDto })
  @ApiNotFoundResponse({ description: 'Kurs topilmadi' })
  updateCourse(
    @Param('id', ParseLeadIdPipe) courseId: string,
    @Body() dto: UpdateAcademyCourseDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AcademyCourseAdminDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.COURSE_UPDATE },
      { actorId: admin.sub, courseId, dto, ip },
    );
  }

  @Put('courses/:id/status')
  @ApiOperation({
    summary: 'E’lon qilish yoki qoralamaga qaytarish',
    description:
      '`PUBLISHED` — sotuvchilar ko‘radi; kamida bitta dars va bitta savol kerak (aks holda 409 ' +
      '`ACADEMY_COURSE_INCOMPLETE`). `DRAFT` — sotuvchilardan yashiriladi, berilgan belgilar saqlanadi.',
  })
  @ApiOkResponse({ type: AcademyCourseAdminDto })
  @ApiConflictResponse({ description: 'Dars yoki savol yo‘q' })
  @ApiNotFoundResponse({ description: 'Kurs topilmadi' })
  setStatus(
    @Param('id', ParseLeadIdPipe) courseId: string,
    @Body() dto: SetAcademyCourseStatusDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AcademyCourseAdminDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.COURSE_STATUS },
      { actorId: admin.sub, courseId, status: dto.status, ip },
    );
  }

  @Delete('courses/:id')
  @ApiOperation({
    summary: 'Kursni o‘chirish',
    description:
      'Kurs, darslar va savollar yashiriladi, videolar o‘chiriladi. Sotuvchi urinishlari va belgilari saqlanadi.',
  })
  @ApiOkResponse({ type: AcademyDeletedDto })
  @ApiNotFoundResponse({ description: 'Kurs topilmadi' })
  async deleteCourse(
    @Param('id', ParseLeadIdPipe) courseId: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AcademyDeletedDto> {
    const deleted = await sendRpc<{ id: string; videoKeys: string[] }>(
      this.identity,
      { cmd: ACADEMY_RPC.COURSE_DELETE },
      { actorId: admin.sub, courseId, ip },
    );
    for (const key of deleted.videoKeys) await this.removeFile(key);
    return { id: deleted.id };
  }

  @Post('courses/:id/lessons/upload')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Dars videosini yuklash uchun imzolangan POST (15 daqiqa)',
    description:
      'Fayl `multipart/form-data` bilan `url` ga yuboriladi: avval `fields` (o‘zgartirmasdan), oxirida `file`. ' +
      'Faqat video/mp4 yoki video/webm; hajm — `ACADEMY_VIDEO_MAX_MB` (sukut 500 MB).',
  })
  @ApiOkResponse({ type: CreativeUploadPolicyDto })
  @ApiBadRequestResponse({
    description: 'Fayl turi yoki hajmi ruxsat etilmagan',
  })
  @ApiNotFoundResponse({ description: 'Kurs topilmadi' })
  async uploadPolicy(
    @Param('id', ParseLeadIdPipe) courseId: string,
    @Body() dto: AcademyVideoUploadRequestDto,
  ): Promise<CreativeUploadPolicyDto> {
    // kurs bor-yo‘qligi — katta fayl yuklangandan keyin emas, oldin aytilsin
    await sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.ADMIN_COURSE },
      { courseId },
    );
    return sendRpc(
      this.files,
      { cmd: ACADEMY_RPC.VIDEO_UPLOAD_POLICY },
      { courseId, contentType: dto.contentType, size: dto.size },
    );
  }

  @Post('courses/:id/lessons')
  @ApiOperation({
    summary: 'Yuklangan video bilan dars qo‘shish',
    description:
      'Yuklash javobidagi `objectKey` yuboriladi. Video tekshiriladi (bor, hajmi, turi, birinchi baytlari); mos ' +
      'kelmasa o‘chiriladi va 400. Takroriy tasdiq o‘sha darsni qaytaradi. Bir kursga 50 tagacha dars.',
  })
  @ApiCreatedResponse({ type: AcademyLessonAdminDto })
  @ApiBadRequestResponse({ description: 'Video yo‘q yoki mos emas' })
  @ApiNotFoundResponse({ description: 'Kurs topilmadi' })
  @ApiConflictResponse({ description: 'Darslar chegarasi' })
  async createLesson(
    @Param('id', ParseLeadIdPipe) courseId: string,
    @Body() dto: CreateAcademyLessonDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AcademyLessonAdminDto> {
    if (!academyKeyFromUpload(dto.objectKey))
      throw new BadRequestException('objectKey noto‘g‘ri');
    const file = await sendRpc<VerifiedAcademyVideo>(
      this.files,
      { cmd: ACADEMY_RPC.VIDEO_VERIFY },
      { courseId, objectKey: dto.objectKey },
    );
    try {
      return await sendRpc<AcademyLessonAdminDto>(
        this.identity,
        { cmd: ACADEMY_RPC.LESSON_CREATE },
        { actorId: admin.sub, courseId, dto, file, ip },
      );
    } catch (error) {
      // aniq yozilmadi (kurs yo‘q, chegara) — video ochiq papkada qolmasin; 5xx/504 da dars yozilgan bo‘lishi
      // mumkin — fayl qoladi, qayta tasdiq o‘sha darsni beradi
      const status = error instanceof HttpException ? error.getStatus() : 500;
      if (status >= 400 && status < 500) await this.removeFile(file.objectKey);
      throw error;
    }
  }

  @Patch('lessons/:lessonId')
  @ApiOperation({
    summary: 'Dars nomi, tavsifi, davomiyligi, tartibi',
    description:
      'Videoni almashtirish uchun darsni o‘chirib, yangisini qo‘shing.',
  })
  @ApiOkResponse({ type: AcademyLessonAdminDto })
  @ApiNotFoundResponse({ description: 'Dars topilmadi' })
  updateLesson(
    @Param('lessonId', ParseLeadIdPipe) lessonId: string,
    @Body() dto: UpdateAcademyLessonDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AcademyLessonAdminDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.LESSON_UPDATE },
      { actorId: admin.sub, lessonId, dto, ip },
    );
  }

  @Delete('lessons/:lessonId')
  @ApiOperation({
    summary: 'Darsni o‘chirish (video ham)',
    description:
      'E’lon qilingan kursning oxirgi darsi o‘chirilmaydi — 409. Belgi bor sotuvchilarda saqlanadi.',
  })
  @ApiOkResponse({ type: AcademyDeletedDto })
  @ApiNotFoundResponse({ description: 'Dars topilmadi' })
  @ApiConflictResponse({ description: 'E’lon qilingan kursning oxirgi darsi' })
  async deleteLesson(
    @Param('lessonId', ParseLeadIdPipe) lessonId: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AcademyDeletedDto> {
    const deleted = await sendRpc<{ id: string; videoKey: string }>(
      this.identity,
      { cmd: ACADEMY_RPC.LESSON_DELETE },
      { actorId: admin.sub, lessonId, ip },
    );
    await this.removeFile(deleted.videoKey);
    return { id: deleted.id };
  }

  @Post('courses/:id/questions')
  @ApiOperation({
    summary: 'Test savoli qo‘shish',
    description:
      'Bitta to‘g‘ri javobli savol: 2–6 variant, `correctIndex` — 0 dan. To‘g‘ri javob sotuvchiga yuborilmaydi.',
  })
  @ApiCreatedResponse({ type: AcademyQuestionAdminDto })
  @ApiNotFoundResponse({ description: 'Kurs topilmadi' })
  @ApiConflictResponse({ description: 'Savollar chegarasi (50)' })
  createQuestion(
    @Param('id', ParseLeadIdPipe) courseId: string,
    @Body() dto: CreateAcademyQuestionDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AcademyQuestionAdminDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.QUESTION_CREATE },
      { actorId: admin.sub, courseId, dto, ip },
    );
  }

  @Patch('questions/:questionId')
  @ApiOperation({ summary: 'Test savolini tahrirlash' })
  @ApiOkResponse({ type: AcademyQuestionAdminDto })
  @ApiNotFoundResponse({ description: 'Savol topilmadi' })
  updateQuestion(
    @Param('questionId', ParseLeadIdPipe) questionId: string,
    @Body() dto: UpdateAcademyQuestionDto,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AcademyQuestionAdminDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.QUESTION_UPDATE },
      { actorId: admin.sub, questionId, dto, ip },
    );
  }

  @Delete('questions/:questionId')
  @ApiOperation({
    summary: 'Test savolini o‘chirish',
    description: 'E’lon qilingan kursning oxirgi savoli o‘chirilmaydi — 409.',
  })
  @ApiOkResponse({ type: AcademyDeletedDto })
  @ApiNotFoundResponse({ description: 'Savol topilmadi' })
  @ApiConflictResponse({ description: 'E’lon qilingan kursning oxirgi savoli' })
  deleteQuestion(
    @Param('questionId', ParseLeadIdPipe) questionId: string,
    @CurrentUser() admin: JwtUser,
    @Ip() ip: string,
  ): Promise<AcademyDeletedDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.QUESTION_DELETE },
      { actorId: admin.sub, questionId, ip },
    );
  }

  /** Video o‘chirilmasa ham javob buzilmaydi (yozuv allaqachon o‘chgan) — faqat log. */
  private async removeFile(objectKey: string): Promise<void> {
    try {
      await sendRpc(
        this.files,
        { cmd: ACADEMY_RPC.VIDEO_REMOVE },
        { objectKey },
      );
    } catch (error) {
      this.logger.warn(
        `Akademiya videosi o‘chirilmadi (${objectKey}): ${(error as Error).message}`,
      );
    }
  }
}
