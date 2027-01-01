import { supabase } from '@/lib/supabaseClient';

function resolveApiBaseUrl() {
  const envBase = import.meta.env.VITE_API_BASE_URL?.trim();
  if (envBase) {
    return envBase.replace(/\/$/, '');
  }
  if (typeof window !== 'undefined') {
    if (window.location.hostname === 'localhost') {
      return 'http://localhost:3001';
    }
    return window.location.origin.replace(/\/$/, '');
  }
  return '';
}

export const adminService = {
  async deleteUser(userId: string): Promise<{ success?: boolean; error?: string }> {
    try {
      // Get the current session
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      
      if (sessionError || !session) {
        console.error('Error getting session:', sessionError);
        return { error: 'Not authenticated. Please log in again.' };
      }
      
      // Call the Edge Function to delete the user from auth.users
      try {
        const { data, error } = await supabase.functions.invoke('delete-user-admin', {
          body: { userId }
        });

        if (error) {
          console.error('Error calling delete function:', error);
          console.error('Error details:', JSON.stringify(error, null, 2));
          
          // Try to get more details from the error
          const errorMessage = data?.error || error.message || 'Failed to delete user';
          return { error: errorMessage };
        }

        if (data?.error) {
          console.error('Error from delete function:', data.error);
          return { error: data.error };
        }

        return { success: true };
      } catch (err) {
        console.error('Exception calling Edge Function:', err);
        return { error: err instanceof Error ? err.message : 'Unknown error' };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
      console.error('Error in adminService.deleteUser:', error);
      return { error: errorMessage };
    }
  },

  async getUsers() {
    try {
      const { data: { user }, error: userError } = await supabase.auth.getUser();
      
      if (userError || !user) {
        console.error('Authentication error:', userError);
        throw new Error('Not authenticated. Please log in again.');
      }

      const { data, error } = await supabase
        .from('profiles')
        .select('id, user_id, email, role, first_name, last_name, display_name, avatar_url, blocked, verified, pjud_verified, created_at, updated_at')
        .order('created_at', { ascending: false });

      if (error) {
        console.error('Database error:', error);
        throw error;
      }

      return { data: data || [], error: null };
    } catch (error) {
      console.error('Error in adminService.getUsers:', error);
      return { 
        data: null, 
        error: error.message || 'Failed to fetch users' 
      };
    }
  },

  async toggleBlockUser(userId: string, blocked: boolean): Promise<{ success?: boolean; error?: string }> {
    try {
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !session?.access_token) {
        return { error: 'Not authenticated. Please log in again.' };
      }

      const response = await fetch(`${resolveApiBaseUrl()}/api/admin/toggle-block-user`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ userId, blocked }),
      });
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        return { error: data?.error || 'Failed to update user status' };
      }
      if (data?.success) {
        return { success: true };
      }

      return { error: data?.error || 'Failed to update user status' };
    } catch (err) {
      console.error('Error in adminService.toggleBlockUser:', err);
      return { 
        error: err instanceof Error ? err.message : 'Failed to update user status'
      };
    }
  }
};
