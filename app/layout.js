import './globals.css';

export const metadata = {
  title: 'مِداد',
  description: 'مساعد ذكي بالعربية',
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#f7f6f2',
};

export default function RootLayout({ children }) {
  return (
    <html lang="ar" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
