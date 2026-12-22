import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ACADEMY_RPC,
  AcademyAnswerDto,
  AcademyCourseStatus,
  CreateAcademyCourseDto,
  CreateAcademyLessonDto,
  CreateAcademyQuestionDto,
  RpcHttpExceptionFilter,
  UpdateAcademyCourseDto,
  UpdateAcademyLessonDto,
  UpdateAcademyQuestionDto,
  VerifiedAcademyVideo,
} from '@app/common';
import { AcademyService } from './academy.service';

interface Actor {
  actorId: string;
  ip?: string;
}

/** BE-85 (SOT-11): akademiya RPC lari — rol tekshiruvi gateway da (admin: ADMIN, SUPERADMIN; sotuvchi: AFFILIATE). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AcademyController {
  constructor(private readonly academy: AcademyService) {}

  @MessagePattern({ cmd: ACADEMY_RPC.ADMIN_COURSES })
  adminCourses() {
    return this.academy.adminCourses();
  }

  @MessagePattern({ cmd: ACADEMY_RPC.ADMIN_COURSE })
  adminCourse(@Payload() data: { courseId: string }) {
    return this.academy.adminCourse(String(data?.courseId));
  }

  @MessagePattern({ cmd: ACADEMY_RPC.COURSE_CREATE })
  createCourse(@Payload() data: Actor & { dto: CreateAcademyCourseDto }) {
    return this.academy.createCourse(String(data.actorId), data.dto, data.ip);
  }

  @MessagePattern({ cmd: ACADEMY_RPC.COURSE_UPDATE })
  updateCourse(
    @Payload() data: Actor & { courseId: string; dto: UpdateAcademyCourseDto },
  ) {
    return this.academy.updateCourse(
      String(data.actorId),
      String(data.courseId),
      data.dto,
      data.ip,
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.COURSE_STATUS })
  setStatus(
    @Payload()
    data: Actor & { courseId: string; status: AcademyCourseStatus },
  ) {
    return this.academy.setStatus(
      String(data.actorId),
      String(data.courseId),
      data.status,
      data.ip,
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.COURSE_DELETE })
  deleteCourse(@Payload() data: Actor & { courseId: string }) {
    return this.academy.deleteCourse(
      String(data.actorId),
      String(data.courseId),
      data.ip,
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.LESSON_CREATE })
  createLesson(
    @Payload()
    data: Actor & {
      courseId: string;
      dto: CreateAcademyLessonDto;
      file: VerifiedAcademyVideo;
    },
  ) {
    return this.academy.createLesson(
      String(data.actorId),
      String(data.courseId),
      data.dto,
      data.file,
      data.ip,
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.LESSON_UPDATE })
  updateLesson(
    @Payload() data: Actor & { lessonId: string; dto: UpdateAcademyLessonDto },
  ) {
    return this.academy.updateLesson(
      String(data.actorId),
      String(data.lessonId),
      data.dto,
      data.ip,
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.LESSON_DELETE })
  deleteLesson(@Payload() data: Actor & { lessonId: string }) {
    return this.academy.deleteLesson(
      String(data.actorId),
      String(data.lessonId),
      data.ip,
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.QUESTION_CREATE })
  createQuestion(
    @Payload()
    data: Actor & { courseId: string; dto: CreateAcademyQuestionDto },
  ) {
    return this.academy.createQuestion(
      String(data.actorId),
      String(data.courseId),
      data.dto,
      data.ip,
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.QUESTION_UPDATE })
  updateQuestion(
    @Payload()
    data: Actor & { questionId: string; dto: UpdateAcademyQuestionDto },
  ) {
    return this.academy.updateQuestion(
      String(data.actorId),
      String(data.questionId),
      data.dto,
      data.ip,
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.QUESTION_DELETE })
  deleteQuestion(@Payload() data: Actor & { questionId: string }) {
    return this.academy.deleteQuestion(
      String(data.actorId),
      String(data.questionId),
      data.ip,
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.COURSES })
  courses(@Payload() data: { userId: string }) {
    return this.academy.courses(String(data?.userId));
  }

  @MessagePattern({ cmd: ACADEMY_RPC.COURSE })
  course(@Payload() data: { userId: string; courseId: string }) {
    return this.academy.course(String(data?.userId), String(data?.courseId));
  }

  @MessagePattern({ cmd: ACADEMY_RPC.LESSON_VIEWED })
  lessonViewed(@Payload() data: { userId: string; lessonId: string }) {
    return this.academy.lessonViewed(
      String(data?.userId),
      String(data?.lessonId),
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.SUBMIT_TEST })
  submitTest(
    @Payload()
    data: {
      userId: string;
      courseId: string;
      answers: AcademyAnswerDto[];
    },
  ) {
    return this.academy.submitTest(
      String(data?.userId),
      String(data?.courseId),
      data?.answers,
    );
  }

  @MessagePattern({ cmd: ACADEMY_RPC.BADGES })
  badges(@Payload() data: { userId: string }) {
    return this.academy.badges(String(data?.userId));
  }
}
