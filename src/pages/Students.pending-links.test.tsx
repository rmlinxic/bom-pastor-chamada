import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks: { students: { id: string; name: string; class_name: string; paroquia_id?: string | null; rematriculado?: boolean | null; rematricula_ano?: number | null }[]; targetYear: number | null } = { students: [{ id: "s", name: "Ana", class_name: "Quarta Etapa", paroquia_id: "p", rematriculado: true, rematricula_ano: 2027 }], targetYear: null };
vi.mock("@/hooks/useStudents", () => ({ useStudents: () => ({ data: mocks.students, isLoading: false }), useParishRematriculaYears: (ids: string[]) => new Map(ids.map((id) => [id, mocks.targetYear])), useDeleteStudent: () => ({ mutate: vi.fn() }), useImportStudents: () => ({ mutate: vi.fn() }) }));
vi.mock("@/hooks/useAttendance", () => ({ useAllAttendance: () => ({ data: [] }) }));
vi.mock("@/hooks/useDocumentos", () => ({ useAllDocumentos: () => ({ data: [] }) }));
vi.mock("@/components/StudentForm", () => ({ default: () => null }));
vi.mock("@/components/DocumentosModal", () => ({ default: ({ student, onClose }: { student: { name: string }; onClose: () => void }) => <div role="dialog">Documentos de {student.name}<button onClick={onClose}>Fechar documentos</button></div> }));
import Students from "./Students";
describe("document links from pending center", () => {
  beforeEach(() => {
    mocks.students = [{ id: "s", name: "Ana", class_name: "Quarta Etapa", paroquia_id: "p", rematriculado: true, rematricula_ano: 2027 }];
    mocks.targetYear = null;
  });
  it("opens only an authorized student's checklist", () => {
    render(<MemoryRouter initialEntries={["/alunos?student=s&documentos=1"]}><Students /></MemoryRouter>);
    expect(screen.getByRole("dialog")).toHaveTextContent("Documentos de Ana");
    fireEvent.click(screen.getByRole("button", { name: "Fechar documentos" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("does not open or show a student absent from the authorized roster", () => {
    render(<MemoryRouter initialEntries={["/alunos?student=outside&documentos=1"]}><Students /></MemoryRouter>);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("Ana")).not.toBeInTheDocument();
    expect(screen.getByText("Cadastro indisponível nesta visualização.")).toBeInTheDocument();
  });

  it("shows each student's rematriculation status and keeps missing year data explicit", () => {
    mocks.students = [
      { id: "s", name: "Ana", class_name: "Quarta Etapa", rematriculado: true, rematricula_ano: 2027 },
      { id: "s2", name: "Bruno", class_name: "Quarta Etapa", rematriculado: false, rematricula_ano: 2027 },
      { id: "s3", name: "Carla", class_name: "Quarta Etapa", rematriculado: false, rematricula_ano: null },
    ];
    render(<MemoryRouter><Students /></MemoryRouter>);
    expect(screen.getByLabelText("Matrícula: 2027 · em dia")).toBeInTheDocument();
    expect(screen.getByLabelText("Matrícula: 2027 · pendente")).toBeInTheDocument();
    expect(screen.getByLabelText("Matrícula: sem ano informado")).toBeInTheDocument();
  });

  it("uses the parish target year and only counts status recorded for that exact year", () => {
    mocks.targetYear = 2028;
    mocks.students = [
      { id: "s", name: "Ana", class_name: "Quarta Etapa", paroquia_id: "p", rematriculado: true, rematricula_ano: 2027 },
      { id: "s2", name: "Bruno", class_name: "Quarta Etapa", paroquia_id: "p", rematriculado: true, rematricula_ano: 2028 },
    ];
    render(<MemoryRouter><Students /></MemoryRouter>);
    expect(screen.getByLabelText("Matrícula: 2028 · pendente")).toBeInTheDocument();
    expect(screen.getByLabelText("Matrícula: 2028 · em dia")).toBeInTheDocument();
  });
});
