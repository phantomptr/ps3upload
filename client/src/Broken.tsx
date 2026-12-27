import { Component, type ReactNode } from "react";
import { t } from "./strings";
import { Button, Notice } from "./ui";

/** A mistake of ours in one screen must not take the others with it: the window would stay empty. */
export class Broken extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <div className="app-page">
        <Notice action={<Button onClick={() => this.setState({ broken: false })}>{t("retry")}</Button>}>{t("said_broken")}</Notice>
      </div>
    );
  }
}
