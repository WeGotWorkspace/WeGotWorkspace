import {
  createTemporaryPassword,
  localCreatedUser,
  mapUserEnabled,
  mapUserProfile,
  removeUserById,
  validateCreateUser,
  validatePasswordChange,
} from "@/admin-core/src/admin-user-directory";
import { isEmailInUseMessage } from "@/lib/email-in-use";
import { isApiError } from "@/lib/api/api-error";
import { mutationErrorMessage } from "@/admin-core/src/admin-mutation-feedback";
import type { AdminMutationSliceArgs } from "@/admin-core/src/admin-mutation-slice";

type UserShell = AdminMutationSliceArgs<"users" | "setUsers" | "currentUser" | "applyAdminData">;

export function useAdminUserMutations({ operations, shell, showSuccess, showError }: UserShell) {
  const { users, setUsers, currentUser, applyAdminData } = shell;

  const createUser = async (
    input: {
      username: string;
      displayName: string;
      email: string;
      isAdmin: boolean;
    },
    /** Called with the reason when the username is the problem, so the dialog can show it by the field. */
    onUsernameError?: (message: string) => void,
    /** Called with the reason when the email address is the problem (already in use). */
    onEmailError?: (message: string) => void,
  ) => {
    const decision = validateCreateUser(users, input.username);
    if (!decision.ok) {
      onUsernameError?.(decision.message);
      showError(decision.message);
      return false;
    }
    if (operations?.createUser) {
      try {
        const next = await operations.createUser({
          username: decision.username,
          password: createTemporaryPassword(),
          displayName: input.displayName.trim(),
          email: input.email.trim() || undefined,
          groups: [],
          isAdmin: input.isAdmin,
        });
        applyAdminData(next);
        showSuccess("User created");
        return true;
      } catch (error) {
        const message = mutationErrorMessage(error, "Could not create user");
        // 400 is the server rejecting the username (taken or not allowed) or the email (in use):
        // the password is generated, so no other field can be the cause.
        if (isApiError(error) && error.status === 400) {
          (isEmailInUseMessage(message) ? onEmailError : onUsernameError)?.(message);
        }
        showError(message);
        return false;
      }
    }
    setUsers((prev) => [
      ...prev,
      localCreatedUser({
        username: decision.username,
        displayName: input.displayName,
        email: input.email,
        createdAt: new Date().toISOString(),
        isAdmin: input.isAdmin,
      }),
    ]);
    showSuccess("User created");
    return true;
  };

  const updateUser = async (
    userId: string,
    input: { displayName: string; email: string; username?: string; isAdmin?: boolean },
    onEmailError?: (message: string) => void,
  ) => {
    const user = users.find((candidate) => candidate.id === userId);
    if (input.isAdmin === false && user?.isAdmin && user.username === currentUser) {
      showError("You cannot remove your own administrator access.");
      return false;
    }
    if (operations?.updateUser) {
      try {
        const next = await operations.updateUser(input.username ?? userId, {
          displayName: input.displayName.trim(),
          email: input.email.trim() || "",
          ...(input.isAdmin === undefined || input.isAdmin === user?.isAdmin
            ? {}
            : { isAdmin: input.isAdmin }),
        });
        applyAdminData(next);
        showSuccess("User updated");
        return true;
      } catch (error) {
        const message = mutationErrorMessage(error, "Could not update user");
        // A 400 can also be a refused role change or a missing principal; only the in-use
        // message belongs on the email field, the toast covers the rest.
        if (isApiError(error) && error.status === 400 && isEmailInUseMessage(message)) {
          onEmailError?.(message);
        }
        showError(message);
        return false;
      }
    }
    setUsers((prev) => mapUserProfile(prev, userId, input));
    showSuccess("User updated");
    return true;
  };

  const setUserEnabled = async (userId: string, enabled: boolean) => {
    const user = users.find((candidate) => candidate.id === userId);
    if (!user) {
      return false;
    }
    if (!enabled && user.username === currentUser) {
      showError("You cannot disable your own account.");
      return false;
    }
    if (operations?.updateUser) {
      try {
        const next = await operations.updateUser(user.username, { enabled });
        applyAdminData(next);
        showSuccess(enabled ? "User enabled" : "User disabled");
        return true;
      } catch (error) {
        showError(mutationErrorMessage(error, "Could not update user"));
        return false;
      }
    }
    setUsers((prev) => mapUserEnabled(prev, userId, enabled));
    showSuccess(enabled ? "User enabled" : "User disabled");
    return true;
  };

  const deleteUser = async (userId: string) => {
    if (operations?.deleteUser) {
      try {
        const next = await operations.deleteUser(userId);
        applyAdminData(next);
        showSuccess("User deleted");
        return true;
      } catch (error) {
        showError(mutationErrorMessage(error, "Could not delete user"));
        return false;
      }
    }
    setUsers((prev) => removeUserById(prev, userId));
    showSuccess("User deleted");
    return true;
  };

  const updateUserPassword = async (input: {
    userId: string;
    password: string;
    confirmPassword: string;
  }) => {
    const passwordError = validatePasswordChange(input.password, input.confirmPassword);
    if (passwordError) {
      showError(passwordError);
      return false;
    }
    if (operations?.updateUser) {
      try {
        const next = await operations.updateUser(input.userId, { password: input.password });
        applyAdminData(next);
      } catch (error) {
        showError(mutationErrorMessage(error, "Could not update password"));
        return false;
      }
    }
    showSuccess("Password updated");
    return true;
  };

  const resetUserMfa = async (userId: string) => {
    const user = users.find((candidate) => candidate.id === userId);
    if (!user) return false;
    if (operations?.resetUserMfa) {
      try {
        applyAdminData(await operations.resetUserMfa(user.username));
      } catch (error) {
        showError(mutationErrorMessage(error, "Could not reset two-factor sign-in"));
        return false;
      }
    } else {
      setUsers((prev) =>
        prev.map((candidate) =>
          candidate.id === userId ? { ...candidate, mfaEnabled: false } : candidate,
        ),
      );
    }
    showSuccess("Two-factor sign-in reset");
    return true;
  };

  return { createUser, updateUser, setUserEnabled, deleteUser, updateUserPassword, resetUserMfa };
}
