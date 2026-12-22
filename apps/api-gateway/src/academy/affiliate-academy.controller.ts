import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import {
  ACADEMY_RPC,
  AcademyAttemptResultDto,
  AcademyBadgeDto,
  AcademyCourseDto,
  AcademyCourseSummaryDto,
  AcademyLessonViewedDto,
  CurrentUser,
  JwtUser,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  SubmitAcademyTestDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';

/**
 * BE-85 (SOT-11): sotuvchi akademiyasi — faqat e’lon qilingan kurslar, «dars ko‘rildi», test va belgi. Test javoblari
 * serverda tekshiriladi; to‘g‘ri javoblar hech bir javobda yo‘q (qabul 2).
 */
@ApiTags('affiliate')
@ApiBearerAuth()
@Roles(Role.AFFILIATE)
@Controller('affiliate/academy')
export class AffiliateAcademyController {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @Get('courses')
  @ApiOperation({ summary: 'Akademiya kurslari va progress' })
  @ApiOkResponse({ type: [AcademyCourseSummaryDto] })
  courses(@CurrentUser() user: JwtUser): Promise<AcademyCourseSummaryDto[]> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.COURSES },
      { userId: user.sub },
    );
  }

  @Get('courses/:id')
  @ApiOperation({
    summary: 'Kurs: darslar (video) va test savollari (to‘g‘ri javobsiz)',
  })
  @ApiOkResponse({ type: AcademyCourseDto })
  @ApiNotFoundResponse({ description: 'Kurs topilmadi yoki e’lon qilinmagan' })
  course(
    @Param('id', ParseLeadIdPipe) courseId: string,
    @CurrentUser() user: JwtUser,
  ): Promise<AcademyCourseDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.COURSE },
      { userId: user.sub, courseId },
    );
  }

  @Post('lessons/:lessonId/viewed')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '«Dars ko‘rildi» belgisi',
    description:
      'Takrorlansa ham xavfsiz. Oxirgi dars belgilansa va test avval o‘tilgan bo‘lsa — shu yerda belgi beriladi ' +
      '(`badgeAwarded: true`). Ilova videoni oxirigacha ko‘rganda yuboradi [taklif].',
  })
  @ApiOkResponse({ type: AcademyLessonViewedDto })
  @ApiNotFoundResponse({ description: 'Dars topilmadi' })
  lessonViewed(
    @Param('lessonId', ParseLeadIdPipe) lessonId: string,
    @CurrentUser() user: JwtUser,
  ): Promise<AcademyLessonViewedDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.LESSON_VIEWED },
      { userId: user.sub, lessonId },
    );
  }

  @Post('courses/:id/attempts')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Test topshirish',
    description:
      'Javoblar serverda tekshiriladi; natijada faqat ball (qaysi savol xato — aytilmaydi). Chegara — ' +
      '`academyPassPercent` (sukut 80%). O‘tdi va hamma dars ko‘rilgan — belgi. O‘tmadi — qayta urinish; kuniga ' +
      '`academyDailyAttempts` ta (sukut 5, 0 — cheksiz), tugasa 429 `ACADEMY_ATTEMPTS_EXHAUSTED`.',
  })
  @ApiOkResponse({ type: AcademyAttemptResultDto })
  @ApiBadRequestResponse({
    description:
      'Savol bu kursniki emas, takroriy javob yoki variant noto‘g‘ri',
  })
  @ApiNotFoundResponse({ description: 'Kurs topilmadi' })
  @ApiTooManyRequestsResponse({ description: 'Bugungi urinishlar tugadi' })
  submit(
    @Param('id', ParseLeadIdPipe) courseId: string,
    @Body() dto: SubmitAcademyTestDto,
    @CurrentUser() user: JwtUser,
  ): Promise<AcademyAttemptResultDto> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.SUBMIT_TEST },
      { userId: user.sub, courseId, answers: dto.answers },
    );
  }

  @Get('badges')
  @ApiOperation({ summary: 'Mening belgilarim' })
  @ApiOkResponse({ type: [AcademyBadgeDto] })
  badges(@CurrentUser() user: JwtUser): Promise<AcademyBadgeDto[]> {
    return sendRpc(
      this.identity,
      { cmd: ACADEMY_RPC.BADGES },
      { userId: user.sub },
    );
  }
}
