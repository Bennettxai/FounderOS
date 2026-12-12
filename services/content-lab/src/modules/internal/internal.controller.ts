import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, UseFilters, UseGuards } from "@nestjs/common";
import { ServiceRoleGuard } from "../auth/service-role.guard";
import { ActingWorkspaceGuard, type ActingRequest } from "./acting-workspace.guard";
import { InternalErrorFilter, LabHttpError } from "./errors";
import { LabService } from "./lab.service";
import { isUuid } from "./workspace-tx";

type Q = Record<string, string | undefined>;
const ws = (r: ActingRequest) => r.cintelWorkspace as string;

/** Provisioning (no acting workspace). */
@Controller("internal/v1/workspaces")
@UseGuards(ServiceRoleGuard)
@UseFilters(InternalErrorFilter)
export class InternalWorkspacesController {
  constructor(private readonly lab: LabService) {}

  @Post()
  @HttpCode(201)
  create(@Body() body: { fos_workspace_id?: string; name?: string }) {
    return this.lab.ensureWorkspace(String(body?.fos_workspace_id ?? ""), String(body?.name ?? ""));
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(@Param("id") id: string, @Headers("x-fos-workspace") fos: string) {
    if (!isUuid(id) || !isUuid(fos)) throw new LabHttpError(404, "not_found", "Not found.");
    await this.lab.deleteWorkspace(id, fos);
  }
}

/** Everything else runs for one acting workspace under RLS (§5.2). */
@Controller("internal/v1")
@UseGuards(ServiceRoleGuard, ActingWorkspaceGuard)
@UseFilters(InternalErrorFilter)
export class InternalController {
  constructor(private readonly lab: LabService) {}

  @Get("sources") sources(@Req() r: ActingRequest, @Query() q: Q) { return this.lab.listSources(ws(r), q); }
  @Post("sources") @HttpCode(201) addSource(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.createSource(ws(r), b); }
  @Post("sources/bulk") @HttpCode(200) bulk(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.bulkSources(ws(r), b); }
  @Patch("sources/:id") patchSource(@Req() r: ActingRequest, @Param("id") id: string, @Body() b: unknown) { return this.lab.patchSource(ws(r), id, b); }
  @Delete("sources/:id") removeSource(@Req() r: ActingRequest, @Param("id") id: string, @Query("keep_posts") keep?: string) { return this.lab.deleteSource(ws(r), id, keep !== "false"); }

  @Post("runs/plan") @HttpCode(200) plan(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.plan(ws(r), b); }
  @Post("runs") @HttpCode(202) start(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.startRun(ws(r), b); }
  @Get("runs") runs(@Req() r: ActingRequest, @Query("state") state?: string, @Query("limit") limit?: string) { return this.lab.listRuns(ws(r), state, Number(limit ?? 50) || 50); }
  @Get("runs/:id") run(@Req() r: ActingRequest, @Param("id") id: string) { return this.lab.getRun(ws(r), id); }
  @Post("runs/:id/stop") @HttpCode(200) stop(@Req() r: ActingRequest, @Param("id") id: string) { return this.lab.stopRun(ws(r), id); }

  @Get("schedule") schedule(@Req() r: ActingRequest) { return this.lab.schedule(ws(r)); }
  @Get("schedule/due") due(@Req() r: ActingRequest, @Query("now") now?: string) { return this.lab.scheduleDue(ws(r), now); }
  @Put("schedule/:job") putSchedule(@Req() r: ActingRequest, @Param("job") job: string, @Body() b: unknown) { return this.lab.putSchedule(ws(r), job, b); }

  @Get("pages/:page") page(@Req() r: ActingRequest, @Param("page") page: string, @Query() q: Q) { return this.lab.page(ws(r), page, q); }
  @Get("sheets/:kind/:id") sheet(@Req() r: ActingRequest, @Param("kind") kind: string, @Param("id") id: string, @Query() q: Q) { return this.lab.sheet(ws(r), kind, id, q); }
  @Get("ask") ask(@Req() r: ActingRequest, @Query() q: Q) { return this.lab.ask(ws(r), q); }
  @Get("setup") setup(@Req() r: ActingRequest, @Query() q: Q) { return this.lab.setup(ws(r), q); }
  @Get("audience") audience(@Req() r: ActingRequest) { return this.lab.audience(ws(r)); }

  @Post("posts/:id/exogenous") @HttpCode(200) exo(@Req() r: ActingRequest, @Param("id") id: string, @Body() b: unknown) { return this.lab.setExo(ws(r), id, b); }
  @Delete("posts/:id/exogenous") unexo(@Req() r: ActingRequest, @Param("id") id: string) { return this.lab.clearExo(ws(r), id); }

  @Post("ideas/prepare") @HttpCode(200) ideasPrepare(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.ideasPrepare(ws(r), b); }
  @Post("ideas/commit") @HttpCode(200) ideasCommit(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.ideasCommit(ws(r), b); }
  @Post("ideas") @HttpCode(201) ideaCreate(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.ideaCreate(ws(r), b); }
  @Post("ideas/:id/state") @HttpCode(200) ideaState(@Req() r: ActingRequest, @Param("id") id: string, @Body() b: unknown) { return this.lab.ideaState(ws(r), id, b); }
  @Get("ideas/:id/handoff") handoff(@Req() r: ActingRequest, @Param("id") id: string, @Query("lab_url") labUrl?: string) { return this.lab.handoff(ws(r), id, labUrl ?? ""); }

  @Post("scripts/prepare") @HttpCode(200) scriptsPrepare(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.scriptsPrepare(ws(r), b); }
  @Post("scripts/commit") @HttpCode(200) scriptsCommit(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.scriptsCommit(ws(r), b); }
  @Patch("scripts/:id") scriptPatch(@Req() r: ActingRequest, @Param("id") id: string, @Body() b: unknown) { return this.lab.scriptPatch(ws(r), id, b); }
  @Post("scripts/:id/restore") @HttpCode(200) restore(@Req() r: ActingRequest, @Param("id") id: string, @Body() b: unknown) { return this.lab.scriptRestore(ws(r), id, b); }
  @Post("scripts/:id/judge/prepare") @HttpCode(200) judgePrepare(@Req() r: ActingRequest, @Param("id") id: string, @Body() b: unknown) { return this.lab.judgePrepare(ws(r), id, b); }
  @Post("scripts/:id/judge/commit") @HttpCode(200) judgeCommit(@Req() r: ActingRequest, @Param("id") id: string, @Body() b: unknown) { return this.lab.judgeCommit(ws(r), id, b); }

  @Post("predictions") @HttpCode(201) predict(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.predict(ws(r), b); }
  @Post("predictions/:id/void") @HttpCode(200) void(@Req() r: ActingRequest, @Param("id") id: string, @Body() b: unknown) { return this.lab.voidPrediction(ws(r), id, b); }
  @Post("tests") @HttpCode(201) test(@Req() r: ActingRequest, @Body() b: unknown) { return this.lab.createTest(ws(r), b); }
  @Patch("tests/:id") patchTest(@Req() r: ActingRequest, @Param("id") id: string, @Body() b: unknown) { return this.lab.patchTest(ws(r), id, b); }
  @Post("radar/events/:id") @HttpCode(200) event(@Req() r: ActingRequest, @Param("id") id: string, @Body() b: unknown) { return this.lab.radarEvent(ws(r), id, b); }

  @Get("usage") usage(@Req() r: ActingRequest, @Query("after") after?: string, @Query("limit") limit?: string) { return this.lab.usage(ws(r), after, limit); }
  @Post("usage/ack") @HttpCode(204) async ack(@Req() r: ActingRequest, @Body() b: unknown) { await this.lab.ack(ws(r), b); }
}
