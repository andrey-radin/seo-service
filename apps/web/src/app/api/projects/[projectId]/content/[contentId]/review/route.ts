import { REQUIRED_BLOCKING_GATE_IDS } from "@seo/shared";
import { getContentDetail, reviewContentVersion } from "@seo/db";
import { getDb, withWorkspace } from "../../../../../../../lib/db";
import { contentItemView, contentReviewView } from "../../../../../../../lib/content-dto";
import {
  contentError,
  contentJson,
  contentReviewBodySchema,
  invalidBody,
  requireContentVersion,
} from "../../../../../../../lib/content-api";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; contentId: string }> };

async function POSTImpl(request: Request, { params }: Context) {
  const { projectId, contentId } = await params;
  try {
    const parsed = contentReviewBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalidBody(parsed.error);
    const scope = await requireContentVersion(projectId, contentId, parsed.data.versionId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    if (scope.item.status !== "review" || scope.item.draftVersionId !== scope.version.id) {
      return contentJson({ error: "Можно ревьюировать только текущую версию, ожидающую проверки" }, { status: 409 });
    }
    if (scope.version.stage !== "fact_checked") {
      return contentJson({ error: "Ревью доступно только для fact_checked-версии" }, { status: 400 });
    }
    if (parsed.data.decision !== "approve" && !parsed.data.comment?.trim()) {
      return contentJson({ error: "Для отклонения и запроса правок нужен комментарий" }, { status: 400 });
    }
    const detail = await withWorkspace(scope.user.workspaceId, () =>
      getContentDetail(getDb(), scope.actor, contentId));
    if (parsed.data.decision === "approve") {
      const byId = new Map(detail.gates.map((gate) => [gate.gateId, gate]));
      const missing = REQUIRED_BLOCKING_GATE_IDS.filter((gateId) => !byId.has(gateId));
      if (missing.length > 0) {
        return contentJson({ error: `Нет результатов обязательных проверок: ${missing.join(", ")}` }, { status: 409 });
      }
      const required = new Set<string>(REQUIRED_BLOCKING_GATE_IDS);
      if (detail.gates.some((gate) =>
        (required.has(gate.gateId) || gate.blocking) && gate.status !== "pass")) {
        return contentJson({ error: "Все обязательные quality gates должны иметь статус pass" }, { status: 409 });
      }
    }
    const result = await withWorkspace(scope.user.workspaceId, () =>
      reviewContentVersion(getDb(), scope.actor, {
        itemId: contentId,
        versionId: scope.version.id,
        decision: parsed.data.decision,
        comment: parsed.data.comment,
      }));
    return contentJson({ item: contentItemView(result.item), review: contentReviewView(result.review) }, { status: 201 });
  } catch (error) {
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

export const POST = withUiApiError("POST /api/projects/[projectId]/content/[contentId]/review", POSTImpl);
