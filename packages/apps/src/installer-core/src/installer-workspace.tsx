import { useState } from "react";
import { useDocumentTitle } from "@/lib/document-title";
import { isPageSecureContext } from "@/lib/secure-context";
import { InstallerAccountPage } from "@/installer-core/src/installer-account-page";
import { InstallerDatabasePage } from "@/installer-core/src/installer-database-page";
import { InstallerReadyPage } from "@/installer-core/src/installer-ready-page";
import { InstallerAttentionPage } from "@/installer-core/src/installer-attention-page";
import { InstallerNotSecurePage } from "@/installer-core/src/installer-not-secure-page";
import { InstallerWelcomePage } from "@/installer-core/src/installer-welcome-page";
import { useInstallerController } from "@/installer-core/src/use-installer-controller";
import type { InstallerWorkspaceProps } from "@/installer-core/src/installer-workspace-props";

export type { InstallerWorkspaceProps };

const SCREEN_TITLES = {
  welcome: "Installer",
  database: "Your data",
  account: "Your account",
  ready: "You got workspace",
  interrupt: "Needs attention",
  notSecure: "Not secure",
} as const;

export function InstallerWorkspace({
  data,
  operations,
  onOpenWorkspace,
  onAdminSignedIn,
  secureContext = isPageSecureContext(),
}: InstallerWorkspaceProps) {
  const controller = useInstallerController({
    data,
    operations,
    onOpenWorkspace,
    onAdminSignedIn,
  });
  // Over http, Get started first shows the warning; going on from there is the admin's confirm.
  const [notSecureShown, setNotSecureShown] = useState(false);
  const showNotSecure = notSecureShown && controller.screen === "welcome";
  useDocumentTitle(SCREEN_TITLES[showNotSecure ? "notSecure" : controller.screen]);

  if (showNotSecure) {
    return (
      <InstallerNotSecurePage
        includeDatabaseStep={controller.includeDatabaseStep}
        onContinue={() => void controller.startSetup()}
      />
    );
  }

  if (controller.screen === "interrupt") {
    return (
      <InstallerAttentionPage
        checks={controller.checks}
        rechecking={controller.actionPending}
        onRerun={() => void controller.rerunChecks()}
      />
    );
  }

  if (controller.screen === "database") {
    return (
      <InstallerDatabasePage
        initialEngine={controller.defaultEngine}
        initialMysql={{
          host: controller.installerState?.db.mysqlHost,
          port:
            controller.installerState?.db.mysqlPort != null
              ? String(controller.installerState.db.mysqlPort)
              : undefined,
          database: controller.installerState?.db.mysqlDb,
          username: controller.installerState?.db.mysqlUser,
        }}
        dataDirPath={controller.installerState?.dataDir?.path}
        dataDirReason={controller.installerState?.dataDir?.reason}
        dataDirInsideWebRoot={controller.installerState?.dataDir?.insideWebRoot}
        connectionError={controller.databaseError}
        connectionErrorCode={controller.databaseErrorCode}
        onContinue={(values) => void controller.continueDatabase(values)}
      />
    );
  }

  if (controller.screen === "account") {
    return (
      <InstallerAccountPage
        includeDatabaseStep={controller.includeDatabaseStep}
        initialUsername={controller.installerState?.adminUsername}
        initialEmail={controller.installerState?.adminEmail}
        usernameTaken={controller.usernameTaken}
        installing={controller.installing}
        onCreateWorkspace={(values) => void controller.createWorkspace(values)}
      />
    );
  }

  if (controller.screen === "ready") {
    return (
      <InstallerReadyPage
        includeDatabaseStep={controller.includeDatabaseStep}
        opening={controller.openingWorkspace}
        onOpenWorkspace={() => void controller.openWorkspace()}
      />
    );
  }

  return (
    <InstallerWelcomePage
      includeDatabaseStep={controller.includeDatabaseStep}
      onGetStarted={() => {
        if (secureContext) void controller.startSetup();
        else setNotSecureShown(true);
      }}
    />
  );
}
