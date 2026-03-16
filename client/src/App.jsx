import { Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './AuthContext.jsx';
import Login     from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';

function Guard({ children }) {
  const { token } = useAuth();
  return token ? children : <Navigate to="/login" replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/"      element={<Guard><Dashboard /></Guard>} />
        <Route path="*"      element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  );
}
