import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import AnoLetivo from "./AnoLetivo";

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), navigate: vi.fn(), toast: vi.fn(), write: vi.fn(), archive: vi.fn(), events: [] as string[] }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "coordinator", paroquia_id: "parish" } }) }));
vi.mock("react-router-dom", () => ({ useNavigate: () => mocks.navigate, useSearchParams: () => [new URLSearchParams()] }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from, rpc: mocks.rpc } }));
vi.mock("@/lib/attendance-archive", () => ({ downloadAttendanceArchive: mocks.archive }));
vi.mock("@/components/ui/select", () => {
  const SelectTriggerMock = () => null;
  return {
    Select: ({ value, onValueChange, children }: { value: string; onValueChange: (value: string) => void; children: React.ReactNode }) => {
      const trigger = React.Children.toArray(children).find((child) => React.isValidElement(child) && child.type === SelectTriggerMock) as React.ReactElement | undefined;
      const triggerProps = trigger?.props ?? {};
      return <select {...triggerProps} value={value} onChange={(event) => onValueChange(event.target.value)}>{children}</select>;
    },
    SelectTrigger: SelectTriggerMock,
    SelectValue: () => null,
    SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => <option value={value}>{children}</option>,
  };
});

const teachers = [{ id: "ana", name: "Ana", etapa: "Primeira Etapa A" }, { id: "bruno", name: "Bruno", etapa: "Segunda Etapa A" }];
const students = [{ id: "student", name: "Aluno", class_name: "Primeira Etapa A", catequista_id: "ana", active: true }, { id: "inactive", name: "Antigo", class_name: "Primeira Etapa A", catequista_id: "ana", active: false }];
const year = new Date().getFullYear();

function setup({ loadingError = false, closed = false, archiveError = false, studentsError = false, largeArchive = false, twoStudents = false, mergeClasses = false } = {}) {
  let studentReads = 0;
  const fixtureStudents = mergeClasses
    ? [{ ...students[0], class_name: "Primeira Etapa A" }, { ...students[0], id: "student-2", name: "Outro Aluno", class_name: "Primeira Etapa B", catequista_id: "bruno" }]
    : largeArchive ? [...students, ...Array.from({ length: 999 }, (_, index) => ({ ...students[1], id: `inactive-${index}` }))] : twoStudents ? [...students, { ...students[0], id: "student-2", name: "Outro Aluno" }] : students;
  const archiveRecords = largeArchive ? Array.from({ length: 1001 }, (_, index) => ({ id: `record-${index}`, student_id: "inactive", date: `${year}-01-10`, status: "presente" })) : null;
  mocks.rpc.mockImplementation(async () => { mocks.events.push("rpc"); return { data: { aptos: 1, pendentes: 0 }, error: null }; });
  mocks.archive.mockImplementation(() => {
    mocks.events.push("archive");
    if (archiveError) throw new Error("download failed");
  });
  mocks.from.mockImplementation((table: string) => {
    const readNumber = table === "students" ? ++studentReads : 0;
    let writing = false;
    let lower = "";
    let upper = "9999";
    let rangeFrom = 0;
    let rangeTo = 999;
    let filterIds: string[] | undefined;
    const records = [
      { student_id: "inactive", date: `${year}-01-10`, status: "presente" },
      { student_id: "student", date: `${year - 1}-01-10`, status: "falta_nao_justificada" },
    ];
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn((_column: string, ids: string[]) => { filterIds = ids; return query; }),
      order: vi.fn().mockReturnThis(),
      range: vi.fn((from: number, to: number) => { rangeFrom = from; rangeTo = to; return query; }),
      maybeSingle: vi.fn().mockReturnThis(),
      gte: vi.fn((_column: string, value: string) => { lower = value; return query; }),
      lte: vi.fn((_column: string, value: string) => { upper = value; return query; }),
      update: (payload: unknown) => { writing = true; mocks.events.push(table); mocks.write(table, payload); return query; },
      insert: (payload: unknown) => { writing = true; mocks.events.push(table); mocks.write(table, payload); return query; },
      upsert: (payload: unknown) => { writing = true; mocks.events.push(table); mocks.write(table, payload); return query; },
      then: (resolve: (value: unknown) => unknown) => {
        const result = writing ? { data: null, error: null }
          : table === "catequistas" ? { data: teachers, error: loadingError ? new Error("unavailable") : null }
          : table === "students" ? { data: fixtureStudents.slice(rangeFrom, rangeTo + 1), error: studentsError && readNumber > 1 ? new Error("students unavailable") : null }
          : table === "anos_catequeticos" ? { data: closed ? { encerrado_em: `${year}-01-01` } : null, error: null }
          : { data: (archiveRecords ?? (table === "attendance" ? records : []))
            .filter((record) => record.date >= lower && record.date <= upper && (!filterIds || filterIds.includes(record.student_id)))
            .slice(rangeFrom, rangeTo + 1), error: null };
        return Promise.resolve(result).then(resolve);
      },
    };
    return query;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><AnoLetivo /></QueryClientProvider>);
  fireEvent.change(screen.getByPlaceholderText("CONFIRMAR"), { target: { value: "CONFIRMAR" } });
  fireEvent.click(screen.getByRole("button", { name: /Prosseguir/ }));
}
function selectValue(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
async function createFutureClass(name = "Segunda Etapa A", teacher = "bruno", origins = ["Primeira Etapa A"]) {
  selectValue("Etapa da nova turma", "Segunda Etapa");
  await waitFor(() => expect(screen.getByRole("button", { name: "Criar turma" })).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Letra da nova turma (opcional)"), { target: { value: name.endsWith(" A") ? "A" : name.split(" ").slice(-1)[0] } });
  fireEvent.click(screen.getByRole("button", { name: "Criar turma" }));
  selectValue(`Catequista de ${name}`, teacher);
  for (const origin of origins) fireEvent.click(screen.getByLabelText(origin));
}
async function closeYear({ plan = true } = {}) {
  if (plan && !screen.queryByLabelText("Catequista de Segunda Etapa A")) {
    await createFutureClass();
  }
  await waitFor(() => expect(screen.getByRole("button", { name: /Revisar/ })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: /Revisar/ }));
  fireEvent.click(screen.getByRole("button", { name: "Baixar arquivo e Encerrar Ano" }));
}
afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.events.length = 0; });

describe("academic year transition", () => {
  it("starts with no future classes and requires explicit class, teacher, and continuation choices", async () => {
    setup();
    await waitFor(() => expect(screen.getByRole("button", { name: /Revisar/ })).toBeDisabled());
    await screen.findByText("Nenhuma turma futura criada.");
    expect(screen.queryByLabelText("Catequista de Segunda Etapa A")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Revisar/ }));
    expect(mocks.rpc).not.toHaveBeenCalled();
    await createFutureClass("Segunda Etapa A", "bruno", []);
    expect(screen.getByRole("button", { name: /Revisar/ })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Primeira Etapa A"));
    expect(screen.getByRole("button", { name: /Revisar/ })).toBeEnabled();
    await closeYear({ plan: false });
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith(`/coordenador?ano=${year}`));
    expect(mocks.events.slice(0, 2)).toEqual(["archive", "rpc"]);
    expect(mocks.rpc).toHaveBeenCalledWith("close_catechetical_year", expect.objectContaining({
      p_destinations: [{ student_id: "student", destino_class_name: "Segunda Etapa A", destino_catequista_id: "bruno" }],
      p_assignments: [{ turma: "Segunda Etapa A", catequistaId: "bruno" }],
    }));
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it("archives every student and attendance/mass row beyond the 1000-row response cap", async () => {
    setup({ largeArchive: true });
    await closeYear();
    await waitFor(() => expect(mocks.archive).toHaveBeenCalled());
    const archive = mocks.archive.mock.calls[0][0];
    expect(archive.students).toHaveLength(1001);
    expect(archive.students.some((student: { id: string }) => student.id === "inactive-998")).toBe(true);
    expect(archive.attendance).toHaveLength(1001);
    expect(archive.massAttendance).toHaveLength(1001);
    expect(archive.attendance.some((record: { id: string }) => record.id === "record-1000")).toBe(true);
    expect(archive.massAttendance.some((record: { id: string }) => record.id === "record-1000")).toBe(true);
    expect(mocks.events[0]).toBe("archive");
  });
  it("requires a teacher for every created class", async () => {
    setup();
    await waitFor(() => expect(screen.getByRole("button", { name: /Revisar/ })).toBeDisabled());
    await createFutureClass("Segunda Etapa A", "bruno", []);
    expect(screen.getByRole("button", { name: /Revisar/ })).toBeDisabled();
    selectValue("Catequista de Segunda Etapa A", "ana");
    expect(screen.getByRole("button", { name: /Revisar/ })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Primeira Etapa A"));
    expect(screen.getByRole("button", { name: /Revisar/ })).toBeEnabled();
  });
  it("merges two origin classes into one future class with the chosen teacher", async () => {
    setup({ mergeClasses: true });
    await waitFor(() => expect(screen.getByRole("button", { name: /Revisar/ })).toBeDisabled());
    await createFutureClass("Segunda Etapa A", "bruno", []);
    expect(screen.getByRole("button", { name: /Revisar/ })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Primeira Etapa A"));
    expect(screen.getByRole("button", { name: /Revisar/ })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Primeira Etapa B"));
    expect(screen.getByRole("button", { name: /Revisar/ })).toBeEnabled();
    await closeYear({ plan: false });
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("close_catechetical_year", expect.objectContaining({
      p_destinations: [
        { student_id: "student", destino_class_name: "Segunda Etapa A", destino_catequista_id: "bruno" },
        { student_id: "student-2", destino_class_name: "Segunda Etapa A", destino_catequista_id: "bruno" },
      ],
    })));
  });
  it("keeps optional individual destination overrides for students", async () => {
    setup({ twoStudents: true });
    await createFutureClass();
    await createFutureClass("Segunda Etapa B", "ana", []);
    await waitFor(() => expect(screen.getByRole("button", { name: /Revisar/ })).toBeEnabled());
    fireEvent.click(screen.getByText("Ajustar destino de alunos individualmente"));
    selectValue("Turma de destino de Aluno", "Segunda Etapa B");
    await closeYear({ plan: false });
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("close_catechetical_year", expect.objectContaining({
      p_destinations: [
        { student_id: "student", destino_class_name: "Segunda Etapa B", destino_catequista_id: "ana" },
        { student_id: "student-2", destino_class_name: "Segunda Etapa A", destino_catequista_id: "bruno" },
      ],
    })));
  });
  it("keeps the archive before the single transition RPC when the server rejects the close", async () => {
    setup();
    mocks.rpc.mockImplementationOnce(async () => { mocks.events.push("rpc"); return { data: null, error: new Error("Planejamento desatualizado") }; });
    await closeYear();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Planejamento desatualizado", variant: "destructive" })));
    expect(mocks.events).toEqual(["archive", "rpc"]);
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it("allows closing the previous year in January workflows", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    fireEvent.change(screen.getByLabelText("Ano que será encerrado"), { target: { value: String(year - 1) } });
    fireEvent.click(screen.getByRole("button", { name: /Prosseguir/ }));
    await closeYear();
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("close_catechetical_year", expect.objectContaining({ p_year: year - 1 })));
    expect(mocks.archive).toHaveBeenCalledWith(expect.objectContaining({ year: year - 1 }));
  });
  it("does not write if the archive download fails", async () => {
    setup({ archiveError: true });
    await closeYear();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" })));
    expect(mocks.archive).toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it("does not write if the fresh student snapshot fails", async () => {
    setup({ studentsError: true });
    await closeYear();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" })));
    expect(mocks.archive).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("does not repeat a closed year", async () => {
    setup({ closed: true });
    await closeYear();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Este ano catequético já foi encerrado." })));
    expect(mocks.archive).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("blocks planning if teachers cannot load", async () => {
    setup({ loadingError: true });
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: /Revisar/ })).toBeDisabled();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
