// Adds an "Email Address" row to other people's profiles, above Phone in Contact information.
//
// The email comes from Slack Extra's `/se info` (see lookup.ts), so it's only looked up when you
// click Show, unless "Look up automatically" is on. Emails are kept in memory only, never saved.

import { SlickPlugin } from '$slick';
import { EmailLookup, type Result } from './lookup.ts';
import * as meta from './meta.ts';

type View = { hide: boolean; auto: boolean };
type ProfileShellProps = { profileId?: string; uiComponentName?: string; children?: React.ReactNode };
/** Which of Slack's own profile parts are on screen. The row goes in the first one that is. */
type Places = { contact: boolean; sections: boolean };
type Scope = { userId: string; places: Places; mark: (place: keyof Places, shown: boolean) => void };

const USER_ID = /^[UW][A-Z0-9]+$/;
const personId = (userId?: string) => (userId && USER_ID.test(userId) && userId !== 'USLACKBOT' ? userId : null);

// Components, not ready-made elements: Slack's React isn't there yet when this file first runs.
const Icon = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);
const MailIcon = () => (
  <Icon>
    <rect x="2.75" y="4.75" width="14.5" height="10.5" rx="2" />
    <path d="m3.5 6.25 6.5 4.75 6.5-4.75" />
  </Icon>
);
const CopyIcon = () => (
  <Icon>
    <rect x="7.25" y="7.25" width="9" height="9" rx="1.75" />
    <path d="M12.75 7V5.5a1.75 1.75 0 0 0-1.75-1.75H5.5A1.75 1.75 0 0 0 3.75 5.5V11a1.75 1.75 0 0 0 1.75 1.75H7" />
  </Icon>
);
const CopiedIcon = () => (
  <Icon>
    <path d="m4.5 10.5 3.5 3.5 7.5-8" />
  </Icon>
);

export default class SlackEmail extends SlickPlugin<typeof meta.settings> {
  static readonly id = meta.id;
  static readonly pluginName = meta.pluginName;
  static readonly description = meta.description;
  static readonly category = meta.category;
  static readonly defaultEnabled = false;
  static readonly requiredAPIs = ['rtm', 'members'] as const;
  static readonly settings = meta.settings;
  static readonly liveSettings = ['hideUntilClicked', 'autoLookup'];

  private lookup = new EmailLookup(this.api, (...args) => this.log(...args));
  private view = new this.api.Store<View>({ hide: true, auto: false });

  start() {
    this.onSettingsChange();
    const Profile = React.createContext<Scope | null>(null);

    // One per profile pane: says whose profile it is and which of Slack's parts are showing.
    const ProfileScope = ({ userId, children }: { userId: string | null; children?: React.ReactNode }) => {
      const [places, setPlaces] = React.useState<Places>({ contact: false, sections: false });
      const mark = React.useCallback(
        (place: keyof Places, shown: boolean) =>
          setPlaces((now) => (now[place] === shown ? now : { ...now, [place]: shown })),
        [],
      );
      const scope = React.useMemo(() => (userId ? { userId, places, mark } : null), [userId, places, mark]);
      return <Profile.Provider value={scope}>{children}</Profile.Provider>;
    };

    /** Tells the profile this part is on screen, for as long as it is. Before paint, so nothing flickers. */
    const usePlace = (place: keyof Places, shown: boolean) => {
      const mark = React.useContext(Profile)?.mark;
      React.useLayoutEffect(() => {
        if (!mark || !shown) return;
        mark(place, true);
        return () => mark(place, false);
      }, [mark, place, shown]);
    };

    // Built from Slack's own class names, so it looks like the Phone row under it.
    const EmailRow = ({ userId }: { userId: string }) => {
      const view = this.view.use();
      const [result, setResult] = React.useState<Result | null>(() => this.lookup.peek(userId) ?? null);
      const [busy, setBusy] = React.useState(false);
      const [shown, setShown] = React.useState(false);
      const [copied, setCopied] = React.useState(false);
      const live = React.useRef(true);
      React.useEffect(
        () => () => {
          live.current = false;
        },
        [],
      );

      const load = async (reveal: boolean) => {
        if (busy) return;
        setBusy(true);
        const answer = await this.lookup.get(userId);
        if (!live.current) return;
        setResult(answer);
        setBusy(false);
        if (reveal) setShown(true);
      };
      React.useEffect(() => {
        if (view.auto && !result) void load(false);
      }, [view.auto]);

      const email = result && 'email' in result ? result.email : undefined;
      const visible = !!email && (shown || !view.hide);
      const copy = async () => {
        if (!email) return;
        try {
          await navigator.clipboard.writeText(email);
          setCopied(true);
          setTimeout(() => live.current && setCopied(false), 1500);
        } catch (error) {
          this.log('could not copy the email', error);
        }
      };

      let value: React.ReactNode;
      if (busy) {
        value = <span className="slick-email__note">Looking up…</span>;
      } else if (!result) {
        value = (
          <button
            type="button"
            className="c-link--button"
            onClick={() => void load(true)}
            title="Runs /se info in your DM with Slack Extra"
          >
            Show
          </button>
        );
      } else if ('error' in result) {
        value = (
          <>
            <span className="slick-email__note" role="status">
              {result.error}
            </span>{' '}
            <button type="button" className="c-link--button" onClick={() => void load(true)}>
              Try again
            </button>
          </>
        );
      } else if (!email) {
        value = <span className="slick-email__note">None on record</span>;
      } else if (!visible) {
        value = (
          <button
            type="button"
            className="slick-email__spoiler"
            onClick={() => setShown(true)}
            title="Click to show"
            aria-label="Email hidden. Click to show."
          />
        );
      } else {
        value = (
          <>
            <a className="c-link" href={`mailto:${email}`} target="_blank" rel="noreferrer">
              {email}
            </a>
            {view.hide ? (
              <>
                {' '}
                <button type="button" className="c-link--button slick-email__hide" onClick={() => setShown(false)}>
                  Hide
                </button>
              </>
            ) : null}
          </>
        );
      }

      return (
        <div className="p-rimeto_member_profile_field__contact_info slick-email">
          <div className="p-rimeto_member_profile_field__contact_icon">
            <MailIcon />
          </div>
          <div className="p-rimeto_member_profile_field">
            <div className="p-rimeto_member_profile_field__primary">
              <div className="p-rimeto_member_profile_field__label">Email Address</div>
              <div className="p-rimeto_member_profile_field__value">{value}</div>
            </div>
          </div>
          {visible ? (
            <div className="p-rimeto_member_profile_field__copy">
              <button
                type="button"
                className="c-button-unstyled c-icon_button c-icon_button--size_small c-icon_button--type_outline"
                onClick={() => void copy()}
                title={copied ? 'Copied' : 'Copy email'}
                aria-label={copied ? 'Copied' : 'Copy email'}
              >
                {copied ? <CopiedIcon /> : <CopyIcon />}
              </button>
            </div>
          ) : null}
        </div>
      );
    };

    // For people with no Contact information section of their own (no phone number): the same row
    // under its own heading. Keyed by person, so switching profiles starts with nothing shown.
    const OwnSection = ({ userId }: { userId: string }) => (
      <div className="p-r_member_profile_section slick-email-section">
        <div>
          <div className="p-r_member_profile_section_header">Contact information</div>
        </div>
        <div className="p-r_member_profile_section_content">
          <EmailRow key={userId} userId={userId} />
        </div>
      </div>
    );

    // 1. Best: the first row of Slack's own Contact information section, so it sits directly above Phone.
    // That section builds its rows itself and hands them to RimetoProfileSection as children, so the
    // email goes in there. (Each row's icon and box are made by the section, not by the row component:
    // adding the email next to a row component puts it inside that row.)
    const InContact = React.createContext(false);
    this.api.patchComponent<Record<string, unknown>>('ContactInformationSection', (Original) => (props) => (
      <InContact.Provider value={true}>
        <Original {...props} />
      </InContact.Provider>
    ));
    this.api.patchComponent<{ children?: React.ReactNode }>('RimetoProfileSection', (Original) => (props) => {
      const scope = React.useContext(Profile);
      const contact = React.useContext(InContact) && !!scope;
      usePlace('contact', contact);
      if (!scope || !contact) return <Original {...props} />;
      return (
        <Original {...props}>
          <EmailRow key={scope.userId} userId={scope.userId} />
          {props.children}
        </Original>
      );
    });

    // 2. No contact rows: our own section, where Contact information would have been.
    this.api.patchComponent<Record<string, unknown>>('RimetoProfileSections', (Original) => (props) => {
      const scope = React.useContext(Profile);
      usePlace('sections', !!scope);
      return (
        <>
          {scope && !scope.places.contact ? <OwnSection userId={scope.userId} /> : null}
          <Original {...props} />
        </>
      );
    });

    // 3. Neither is on screen: our own section at the end of the profile.
    const LastResort = () => {
      const scope = React.useContext(Profile);
      return scope && !scope.places.contact && !scope.places.sections ? <OwnSection userId={scope.userId} /> : null;
    };

    // The profile pane's scrollable body, the same spot Slick's InstalledApps plugin uses.
    // The shell is passed on in the same shape, so other plugins patching it still recognise it.
    this.api.patchComponent<{ children?: unknown }>('Content', (Original) => (props) => {
      const shell = React.isValidElement<ProfileShellProps>(props.children) ? props.children : null;
      const userId = personId(shell?.props.profileId);
      const sections = shell?.props.children;
      // Not on your own profile: you know your email already.
      const own = !!userId && userId === this.api.members.getCurrentMemberId();
      if (!shell || shell.props.uiComponentName !== 'rimeto_member_profile_flexpane' || !userId || own || !Array.isArray(sections)) {
        // Always wrapped the same way, so the pane isn't rebuilt when a profile opens in it.
        return (
          <ProfileScope userId={null}>
            <Original {...props} />
          </ProfileScope>
        );
      }
      const withEmail = sections.map((child: React.ReactNode) => {
        if (
          !React.isValidElement<{ 'data-qa'?: string; children?: React.ReactNode }>(child) ||
          child.props['data-qa'] !== 'member_profile_pane'
        ) {
          return child;
        }
        return React.cloneElement(child, undefined, child.props.children, <LastResort key="slick-email-last-resort" />);
      });
      return (
        <ProfileScope userId={userId}>
          <Original {...props} children={React.cloneElement(shell, undefined, ...withEmail)} />
        </ProfileScope>
      );
    });
  }

  onSettingsChange() {
    this.api.setStyle(`
      .slick-email__note { opacity: 0.65; }
      .slick-email__hide { margin-left: 6px; font-size: 12px; opacity: 0.65; }
      .slick-email__spoiler {
        display: inline-block;
        width: 150px;
        max-width: 100%;
        height: 16px;
        padding: 0;
        border: 0;
        border-radius: 4px;
        background: rgba(134, 134, 134, 0.45);
        vertical-align: middle;
        cursor: pointer;
      }
      .slick-email__spoiler:hover, .slick-email__spoiler:focus-visible { background: rgba(134, 134, 134, 0.65); }
      .slick-email .p-rimeto_member_profile_field__value { user-select: text; overflow-wrap: anywhere; }
    `);
    this.view.set({ hide: this.config.hideUntilClicked !== false, auto: this.config.autoLookup === true });
  }
}
