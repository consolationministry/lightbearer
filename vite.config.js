import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  base: "./",
  publicDir: "public",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2020",
    rollupOptions: {
      input: {
        index: path.resolve(root, "index.html"),
        videos: path.resolve(root, "videos.html"),
        facebookVideos: path.resolve(root, "facebook-videos.html"),
        youtubeVideos: path.resolve(root, "youtube-videos.html"),
        gallery: path.resolve(root, "gallery.html"),
        audio: path.resolve(root, "audio.html"),
        hymnal: path.resolve(root, "hymnal.html"),
        forms: path.resolve(root, "forms.html"),
        adminForms: path.resolve(root, "admin/forms.html"),
        adminPrayerInbox: path.resolve(root, "admin/prayer-inbox.html"),
        adminIndex: path.resolve(root, "admin/index.html"),
        adminPrayerDetail: path.resolve(root, "admin/prayer-detail.html"),
        pastorRegistration: path.resolve(root, "pastor-registration.html"),
        pastorRegistrationSuccess: path.resolve(root, "pastor-registration-success.html"),
        pastors: path.resolve(root, "pastors.html"),
        pastorProfile: path.resolve(root, "pastor.html"),
        pastorSubmissions: path.resolve(root, "pastor-submissions.html"),
        eldersLogin: path.resolve(root, "elders-login.html"),
        eldersAdmin: path.resolve(root, "elders-admin.html"),
        pastorLogin: path.resolve(root, "pastor-login.html"),
        pastorAuthCallback: path.resolve(root, "pastor-auth-callback.html"),
        pastorDashboard: path.resolve(root, "pastor-dashboard.html"),
        eldersReviews: path.resolve(root, "elders-reviews.html"),
        pastorPaymentCallback: path.resolve(root, "pastor-payment-callback.html"),
        pastorReceipt: path.resolve(root, "pastor-receipt.html"),
        pastorPasswordReset: path.resolve(root, "pastor-password-reset.html"),
        pastorPasswordSetup: path.resolve(root, "pastor-password-setup.html"),
        pastorTempPassword: path.resolve(root, "pastor-temp-password.html"),
        eldersManageAdmins: path.resolve(root, "elders-manage-admins.html"),
        eldersPasswordSetup: path.resolve(root, "elders-password-setup.html")
      }
    }
  }
});
