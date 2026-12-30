import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), upload: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc, storage: { from: () => ({ upload: mocks.upload }) } } }));
vi.mock("@/hooks/useParoquias", () => ({ useParoquias: () => ({ data: [{ id: "p1", nome: "Comunidade", ativa: true }], isLoading: false, isError: false }) }));
vi.mock("@/hooks/usePublicJustificationSelection", () => ({
  publicJustificationStages: () => ["Quarta Etapa"],
  publicJustificationStudentsForStage: (items: unknown[]) => items,
  usePublicJustificationClasses: (parishId: string) => ({ data: parishId ? [{ class_name: "Quarta Etapa" }] : [], isLoading: false }),
  usePublicJustificationStudents: (parishId: string, stage: string) => ({ data: parishId && stage ? [{ id: "s1", name: "Ana Silva", class_name: "Quarta Etapa" }] : [], isLoading: false }),
}));
import Rematricula from "./Rematricula";

function choose(index: number, option: string) {
  fireEvent.keyDown(screen.getAllByRole("combobox")[index], { key: "ArrowDown" });
  fireEvent.click(screen.getByRole("option", { name: option }));
}
function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><Rematricula /></QueryClientProvider>);
}

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", { configurable: true, value: () => false });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value: () => undefined });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", { configurable: true, value: () => undefined });
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.upload.mockResolvedValue({ error: null });
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === "get_public_rematricula_classes") return { data: [{ class_name: "Quarta Etapa" }], error: null };
    if (name === "get_public_rematricula_students") return { data: [{ id: "s1", name: "Ana Silva", class_name: "Quarta Etapa" }], error: null };
    if (name === "get_public_rematricula") return { data: [{ student_id: "s1", name: "Ana Silva", class_name: "Quarta Etapa", year: 2027, payment_instructions: "Instruções cadastradas", fee_cents: 10000, documents: [{ key: "batismo", status: "missing" }] }], error: null };
    if (name === "begin_public_rematricula") return { data: { id: "r1", upload_token: "secret" }, error: null };
    if (name === "submit_public_rematricula") return { data: null, error: null };
    throw new Error(`Unexpected RPC ${name}`);
  });
});

describe("public rematricula", () => {
  it.each([
    ["registered", "Matrícula em dia"],
    ["submitted", "Rematrícula aguardando aprovação"],
  ])("shows the %s status without offering a duplicate form", async (status, message) => {
    mocks.rpc.mockImplementation(async (name: string) => name === "get_public_rematricula_classes" ? { data: [{ class_name: "Quarta Etapa" }], error: null } : name === "get_public_rematricula_students" ? { data: [{ id: "s1", name: "Ana Silva", class_name: "Quarta Etapa" }], error: null } : ({
      data: [{
        student_id: "s1", name: "Ana Silva", class_name: "Quarta Etapa", year: 2027,
        registration_status: status, documents: [], fee_cents: 10000,
      }],
      error: null,
    }));
    renderPage();
    await waitFor(() => expect(screen.getAllByRole("combobox")).toHaveLength(3));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Etapa" })).toBeEnabled());
    choose(1, "Quarta Etapa");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Nome do catequizando" })).toBeEnabled());
    choose(2, "Ana Silva");

    await screen.findByText(message);
    expect(screen.queryByLabelText("Nome do responsável")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Enviar pedido de rematrícula" })).not.toBeInTheDocument();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("selects by public roster, requires each PDF and receipt, then submits without login", async () => {
    renderPage();
    await waitFor(() => expect(screen.getAllByRole("combobox")).toHaveLength(3));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Etapa" })).toBeEnabled());
    choose(1, "Quarta Etapa");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Nome do catequizando" })).toBeEnabled());
    choose(2, "Ana Silva");
    await screen.findByText("Taxa de rematrícula");
    expect(screen.getByText("Taxa de rematrícula de Ana Silva - Quarta Etapa")).toBeVisible();
    expect(screen.getByRole("button", { name: "Copiar descrição" })).toBeEnabled();
    const submit = screen.getByRole("button", { name: "Enviar pedido de rematrícula" });
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Nome do responsável"), { target: { value: "Maria Silva" } });
    fireEvent.change(screen.getByLabelText("Telefone para contato"), { target: { value: "41999990000" } });
    fireEvent.click(screen.getByText(/Confirmo que os dados informados/));
    const pdf = new File(["%PDF-test"], "documento.pdf", { type: "application/pdf" });
    const fileInputs = screen.getAllByLabelText("Enviar PDF", { selector: "input" });
    fireEvent.change(fileInputs[0], { target: { files: [pdf] } });
    expect(screen.getByRole("combobox", { name: "Nome do catequizando" })).toBeDisabled();
    await waitFor(() => expect(fileInputs[1]).toBeEnabled());
    fireEvent.change(fileInputs[1], { target: { files: [pdf] } });
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("submit_public_rematricula", expect.objectContaining({ p_request_id: "r1", p_upload_token: "secret", p_form_data: expect.objectContaining({ parent_name: "Maria Silva", consent: true }) })));
    await screen.findByText("Pedido recebido para conferência");
  });
});
