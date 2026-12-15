import "./style.css";
import type { ReactNode } from "react";
import project from '../project.json';
export const metadata = {
  title: project.name,
  description: 'Customer onboarding projects and private workspaces.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
