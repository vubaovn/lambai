# Làm Bài VB (`lambai.chamthi.io.vn`) — v1.0-b1-d78

Hệ thống giao đề và làm bài trực tuyến chuẩn cấu trúc **GDPT 2018** của hệ sinh thái **Chấm Thi VB**.

## Kiến trúc 100% Cloudflare Free (không cần thẻ thanh toán)
- **Frontend & API:** Cloudflare Pages + Workers + **D1 Database** (`quantri/schema_d1.sql`).
- **Xử lý đề Word (`.docx`) & LaTeX (`.tex`/`.zip`):** Chạy 100% trực tiếp trên trình duyệt qua 4 lõi CDN `cdn.chamthi.io.vn/engines/*.v1.js?v=v12b1d20`:
  - Tự động chuyển **MathType → Word Equation / KaTeX** trên trình duyệt.
  - Tự động nén ảnh nặng sang **WebP/JPEG** trước khi lưu vào D1 (tránh trần 2 MB/dòng).
  - Cảnh báo ngay nếu đề Word chứa ảnh hình vẽ `.wmf`/`.emf` cũ.
- **Không còn máy chủ `lambai-vb-api` trên Render.**
- **Tùy chọn duy nhất bên ngoài:** `https://tronde-tex-api.onrender.com/api/render-tikz` (dùng chung từ TRONDE TeX) chỉ gọi khi đề LaTeX có hình `tikzpicture`.

## Triển khai
1. Tạo / cập nhật schema D1 từ `quantri/schema_d1.sql`.
2. Cấu hình biến môi trường trên Cloudflare Pages: `ADMIN_PIN`, `TOKEN_SECRET` (khóa dài >= 24 ký tự).
3. Đẩy mã nguồn lên GitHub để Cloudflare Pages tự triển khai.
