export interface Cosm2Node {
  type: "col" | "row" | "win" | "h" | "t" | "m" | "tgl" | "btn";
  id?: string;
  title?: string;
  size?: string;
  text?: string;
  label?: string;
  value?: string;
  on?: boolean;
  variant?: "primary" | "danger" | "secondary" | "ghost";
  children?: Cosm2Node[];
}

/** Throws SyntaxError("L<line>:<code>") on anything it does not understand. */
export function parseCOSM(source: string): { v: 1; root: Cosm2Node };
