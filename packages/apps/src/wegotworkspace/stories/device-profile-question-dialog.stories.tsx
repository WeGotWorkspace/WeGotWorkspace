import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ASK_PROFILE_IN_AUTOMATION_KEY,
  DeviceProfileQuestionDialog,
} from "@/wegotworkspace/src/device-profile-question-dialog";
import { STORAGE_POLICY_KEY } from "@/lib/offline/core/storage-policy";

const meta = {
  title: "Features/Workspace/Device profile question",
  component: DeviceProfileQuestionDialog,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => {
      window.localStorage.removeItem(STORAGE_POLICY_KEY);
      window.localStorage.setItem(ASK_PROFILE_IN_AUTOMATION_KEY, "1");
      return <Story />;
    },
  ],
} satisfies Meta<typeof DeviceProfileQuestionDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shown once, at the first sign-in on a device that has not answered. */
export const Default: Story = {};
