import './globals.css';

export const metadata = {
  title: 'مِداد',
  description: 'مساعد ذكي بالعربية',
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0b0d12',
};

export default function RootLayout({ children }) {
  return (
    <html lang="ar" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
