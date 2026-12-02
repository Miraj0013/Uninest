import { Navigate, Route, Routes } from 'react-router-dom'
import { GuestOnly, RequireAuth } from './auth/RouteGuards.jsx'
import Layout from './components/Layout.jsx'
import AttemptPage from './pages/AttemptPage.jsx'
import DocumentsPage from './pages/DocumentsPage.jsx'
import ExamDetailPage from './pages/ExamDetailPage.jsx'
import ExamEditorPage from './pages/ExamEditorPage.jsx'
import ExamsPage from './pages/ExamsPage.jsx'
import FeedPage from './pages/FeedPage.jsx'
import HomePage from './pages/HomePage.jsx'
import ProfilePage from './pages/ProfilePage.jsx'
import ForgotPasswordPage from './pages/ForgotPasswordPage.jsx'
import LibraryPage from './pages/LibraryPage.jsx'
import LoginPage from './pages/LoginPage.jsx'
import PostPage from './pages/PostPage.jsx'
import ReaderPage from './pages/ReaderPage.jsx'
import RegisterPage from './pages/RegisterPage.jsx'
import ResetPasswordPage from './pages/ResetPasswordPage.jsx'

const auth = (page) => <RequireAuth>{page}</RequireAuth>

export default function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/login" element={<GuestOnly><LoginPage /></GuestOnly>} />
        <Route path="/register" element={<GuestOnly><RegisterPage /></GuestOnly>} />
        <Route path="/forgot-password" element={<GuestOnly><ForgotPasswordPage /></GuestOnly>} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />

        <Route path="/" element={auth(<HomePage />)} />
        <Route path="/discuss" element={auth(<FeedPage />)} />
        <Route path="/profile" element={auth(<ProfilePage />)} />
        <Route path="/posts/:id" element={auth(<PostPage />)} />
        <Route path="/library" element={auth(<LibraryPage />)} />
        <Route path="/materials/:id" element={auth(<ReaderPage />)} />
        <Route path="/uploads" element={auth(<DocumentsPage />)} />
        <Route path="/exams" element={auth(<ExamsPage />)} />
        <Route path="/exams/new" element={auth(<ExamEditorPage />)} />
        <Route path="/exams/:id" element={auth(<ExamDetailPage />)} />
        <Route path="/exams/:id/edit" element={auth(<ExamEditorPage key="edit" />)} />
        <Route path="/attempts/:id" element={auth(<AttemptPage />)} />

        {/* Old addresses (before the redesign). */}
        <Route path="/explore" element={<Navigate to="/library" replace />} />
        <Route path="/assistant" element={<Navigate to="/library" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  )
}
