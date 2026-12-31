# Làm Bài VB (`lambai.chamthi.io.vn`)

Ứng dụng web làm bài trắc nghiệm trực tuyến thuộc hệ sinh thái **Chấm Thi VB (`chamthi.io.vn`)**, hỗ trợ tải trực tiếp đề gốc `.docx` soạn theo chuẩn **TRONDE** (cấu trúc 3 phần GDPT 2018), tự động nhận diện đáp án, tạo link cho học sinh làm bài, chấm điểm tự động và xuất kết quả (Excel `.xlsx` + Phiếu kết quả PDF).

## Triển khai nhanh (GitHub + Cloudflare Pages + Render)

### 1. Đẩy mã nguồn lên GitHub (`lambai`)
Đẩy toàn bộ thư mục này lên repository `lambai` của bạn.

### 2. Triển khai Backend (`lambai-vb-api` trên Render)
1. Vào Render → **New +** → **Blueprint** (hoặc **Web Service**) → chọn repo `lambai`.
2. Nếu tạo thủ công: Root Directory = `backend`, Runtime = `Docker`, Health Check Path = `/api/health`.
3. Cài các biến môi trường (Environment Variables):
   - `ADMIN_PIN`: Mã PIN đăng nhập trang giáo viên (bắt buộc đổi khỏi `123456`).
   - `CANONICAL_ORIGIN`: `https://lambai.chamthi.io.vn`
   - **Kho lưu trữ bền vững Cloudflare D1** (khuyên dùng để Render Free restart không mất dữ liệu):
     - Tạo 1 database D1 trên Cloudflare tên `lambai_db`, chạy `backend/schema_d1.sql`.
     - Điền 3 biến: `CF_ACCOUNT_ID`, `CF_D1_DATABASE_ID`, `CF_API_TOKEN` (API Token có quyền `D1:Edit`).

### 3. Triển khai Frontend (`lambai.chamthi.io.vn` trên Cloudflare Pages)
1. Vào Cloudflare Pages → **Create a project** → nối repo GitHub `lambai`.
2. Build output directory: `frontend` (Build command để trống).
3. Gắn Custom domain: `lambai.chamthi.io.vn`.

### 4. Đường dẫn sử dụng
- **Trang giáo viên:** `https://lambai.chamthi.io.vn/admin.html`
- **Trang học sinh:** `https://lambai.chamthi.io.vn/?de=MA_DE`
- **Tra cứu kết quả cá nhân:** `https://lambai.chamthi.io.vn/?de=MA_DE&kq=MA_BAI_NOP`

## Hướng dẫn sử dụng nhanh
- **Giáo viên (`/admin.html`):** Đăng nhập PIN/tài khoản → tải file `.docx` (hỗ trợ cả chuẩn gạch chân TRONDE lẫn đề có bảng đáp án cuối tệp, công thức OMML và `<sub>`/`<sup>` Lý–Hóa) → kiểm tra thang điểm/cảnh báo → tạo link gửi học sinh → xem bảng điểm, lọc câu sai, xuất CSV hoặc in phiếu PDF.
- **Học sinh (`/`):** Mở link đề thi → nhập Họ tên, Lớp, SBD → làm bài 3 phần (chọn A/B/C/D, Đúng/Sai, Trả lời ngắn) có chế độ tập trung di động → nộp bài và xem điểm/lời giải chi tiết theo cấu hình giáo viên.
