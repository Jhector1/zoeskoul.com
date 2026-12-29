import "../../../../packages/ui-styles/colors.css";
import "grapesjs/dist/css/grapes.min.css";
import "./mail.css";
export const metadata = { title: "ZoeMail · Business email", robots: { index: false, follow: false } };
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
