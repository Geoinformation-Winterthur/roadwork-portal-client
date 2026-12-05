import { Component, Input, OnInit, ViewChild, ElementRef } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { NgModel } from '@angular/forms';
import { UserService } from '../../services/user.service';
import { OrganisationService } from '../../services/organisation.service';
import { ActivityResponsibilityService } from '../../services/activity-responsibility.service';
import { RoadWorkActivityFeature } from '../../model/road-work-activity-feature';
import { ActivityResponsibilityFeature } from '../../model/activity-responsibility-feature';
import { OrganisationalUnit } from '../../model/organisational-unit';
import { User } from '../../model/user';
import { DateHelper } from 'src/helper/date-helper';
import { ManagementArea } from 'src/model/management-area';
import { RoadWorkNeedFeature } from 'src/model/road-work-need-feature';
import { CdkTextareaAutosize } from '@angular/cdk/text-field';
import { MatDatepickerInputEvent } from '@angular/material/datepicker';

@Component({
  selector: 'app-activity-properties',
  templateUrl: './activity-properties.component.html',
  styleUrls: ['./activity-properties.component.css']
})
export class ActivityPropertiesComponent implements OnInit {

  @ViewChild('projectKindCtrl') projectKindCtrl!: NgModel;

  /** The road work activity features from the parent. */
  @Input() roadWorkActivityFeature!: RoadWorkActivityFeature;

  /** Project kinds from the parent. */
  @Input() projectKindOptions!: { value: string; label: string }[];

  /** Management area from the parent. */
  @Input() managementArea?: ManagementArea;

  /** Involved organisation names from the parent */
  @Input() involvedOrgsNames: string[] = [];

  @Input() primaryNeed: RoadWorkNeedFeature = new RoadWorkNeedFeature();

  // Preserve live needs as the authoritative source; imported organisations are display-only.
  get displayedInitiatorOrganisation(): string {
    return this.primaryNeed?.properties?.orderer?.organisationalUnit?.abbreviation?.trim()
      || this.roadWorkActivityFeature?.properties?.importedInitiatorOrganisation || '';
  }

  get displayedParticipantOrganisations(): string[] {
    return [...new Set([...(this.involvedOrgsNames || []),
      ...(this.roadWorkActivityFeature?.properties?.importedParticipantOrganisations || [])].filter(Boolean))].sort();
  }

  /** Injected services stored for reuse in methods. */
  private activityResponsibilityService: ActivityResponsibilityService;

  public userService: UserService;
  public organisationService: OrganisationService;
  public projectResponsibilityFeature: ActivityResponsibilityFeature = new ActivityResponsibilityFeature();
  public phaseResponsibilityFeatures: ActivityResponsibilityFeature[] = [];
  public deletedPhaseResponsibilityFeatures: ActivityResponsibilityFeature[] = [];
  public allOrganisationalUnits: OrganisationalUnit[] = [];
  public organisationalUnits: OrganisationalUnit[] = [];
  public allUsers: User[] = [];
  public projectManagerUsersByOrganisationalUnit: Record<string, User[]> = {};
  public showRoadConditionInfo: boolean = false;

  constructor(userService: UserService, organisationService: OrganisationService, activityResponsibilityService: ActivityResponsibilityService) {
    this.userService = userService;
    this.organisationService = organisationService;
    this.activityResponsibilityService = activityResponsibilityService
  }

  ngOnInit() {
    this.refresh();
  }

  validateProjectKind(): boolean {
    if (this.projectKindCtrl) {
      this.projectKindCtrl.control.markAsTouched();
      this.projectKindCtrl.control.updateValueAndValidity();
    }

    if (this.projectKindCtrl.invalid) {
      return false;
    }

    return true;
  }

  @ViewChild('autosize')
  private autosize!: CdkTextareaAutosize;

  @ViewChild('commentTextarea')
  private commentTextarea!: ElementRef<HTMLTextAreaElement>;

  private visibilityObserver?: IntersectionObserver;

  public ngAfterViewInit(): void {
    // Required to resize text field when content is changed from outside,
    // because the size is not update during the value change because it is invisible
    // E.g. assignedRoadWorkNeed.properties.comment from needs-of-activity
    this.visibilityObserver = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) {
        this.autosize.resizeToFitContent(true);
      }
    });

    this.visibilityObserver.observe(
      this.commentTextarea.nativeElement
    );
  }

  public ngOnDestroy(): void {
    this.visibilityObserver?.disconnect();
  }

  async refresh() {
    // load project project responsibility feature
    this.projectResponsibilityFeature = await this.activityResponsibilityService.getProjectActivityResponsibility(this.roadWorkActivityFeature.properties.uuid);

    // load phase project responsibility features
    this.phaseResponsibilityFeatures = await this.activityResponsibilityService.getPhaseActivityResponsibilities(this.roadWorkActivityFeature.properties.uuid);

    // load organisational units
    this.allOrganisationalUnits = await firstValueFrom(this.organisationService.getAllOrgTypes(false));

    // load users
    this.allUsers = await firstValueFrom(this.userService.getAllUsers())

    await this.refreshProjectManagerUsers();
  }

  async refreshProjectManagerUsers() {
    // get the relevant users (project managers)
    // filters:
    // - user is active
    // - is (not) member of tba depending on selected value in "Umsetzung durch Dritte"
    const tbaSelected = !this.roadWorkActivityFeature.properties.implementationByThird;
    const projectManagerUsers = this.allUsers.filter(user => user.active && user.organisationalUnit?.isCivilEngineering === tbaSelected);

    // map the relevant users (project managers) to a dictionary by organisational unit (key: orgUnit, value: user[])
    this.projectManagerUsersByOrganisationalUnit = projectManagerUsers.reduce((orgUnit, user) => {
      if (!orgUnit[user.organisationalUnit.uuid]) {
        orgUnit[user.organisationalUnit.uuid] = [];
      }

      orgUnit[user.organisationalUnit.uuid].push(user);
      return orgUnit;
    }, {} as Record<string, User[]>);

    // Keep assigned units visible, including historical assignments with no active users.
    const assignedUnits = new Set([
      this.projectResponsibilityFeature.properties.uuidOrganisationalUnit,
      ...this.phaseResponsibilityFeatures.map(item => item.properties.uuidOrganisationalUnit)
    ].filter(Boolean));
    this.organisationalUnits = this.allOrganisationalUnits.filter(
      orgUnit => Object.prototype.hasOwnProperty.call(this.projectManagerUsersByOrganisationalUnit, orgUnit.uuid)
        || assignedUnits.has(orgUnit.uuid)
    );
  }

  getResponsibilityUsers(responsibilityFeature: ActivityResponsibilityFeature): User[] {
    const properties = responsibilityFeature.properties;
    const users = this.projectManagerUsersByOrganisationalUnit[properties.uuidOrganisationalUnit] ?? [];
    const assignedUser = this.allUsers.find(user => user.uuid === properties.uuidUser);

    // Preserve this row's assigned person even if inactive or now employed by another unit.
    return assignedUser && !users.some(user => user.uuid === assignedUser.uuid)
      ? [...users, assignedUser]
      : users;
  }

  onUserChange(responsibilityFeature: ActivityResponsibilityFeature) {
    if (responsibilityFeature.properties.uuidUser) {
      responsibilityFeature.properties.personName = '';
    }
  }

  async save() {
    // add/update project responsibility feature
    if (this.projectResponsibilityFeature.properties.isChanged()) {
      if (this.projectResponsibilityFeature.properties.uuid == "") {
        this.projectResponsibilityFeature.properties.uuidRoadworkActivity = this.roadWorkActivityFeature.properties.uuid;
        await this.activityResponsibilityService.addActivityResponsibility(this.projectResponsibilityFeature);
      }
      else {
        await this.activityResponsibilityService.updateActivityResponsibility(this.projectResponsibilityFeature);
      }
    }

    // add/update phase responsibility entries
    for (const phaseResponsibilityFeature of this.phaseResponsibilityFeatures) {
      if (phaseResponsibilityFeature.properties.isChanged()) {
        if (phaseResponsibilityFeature.properties.uuid == "") {
          await this.activityResponsibilityService.addActivityResponsibility(phaseResponsibilityFeature);
        }
        else {
          await this.activityResponsibilityService.updateActivityResponsibility(phaseResponsibilityFeature);
        }
      }
    }

    // delete phase responsibility entries
    for (const deletedPhaseResponsibilityFeature of this.deletedPhaseResponsibilityFeatures) {
      if (deletedPhaseResponsibilityFeature.properties.uuid) {
        await this.activityResponsibilityService.deleteActivityResponsibility(deletedPhaseResponsibilityFeature.properties.uuid);
      }
    }

    // reload elements
    await this.refresh();
  }

  normalizeDate(event: MatDatepickerInputEvent<Date>): void {
    return DateHelper.normalizeDate(event);
  }

  onOeChange(responsibilityFeature: ActivityResponsibilityFeature) {
    responsibilityFeature.properties.uuidUser = '';
  }

  onRemovePhaseResponsibilityClick(phaseResponsibilityFeature: ActivityResponsibilityFeature) {
    this.phaseResponsibilityFeatures = this.phaseResponsibilityFeatures.filter(elem => elem !== phaseResponsibilityFeature);

    if (phaseResponsibilityFeature.properties.uuid) {
      this.deletedPhaseResponsibilityFeatures.push(phaseResponsibilityFeature);
    }

    this.refreshProjectManagerUsers();
  }

  addResponsibilityClick() {
    // Add an empty one (new)
    const newActivityResponsibility = new ActivityResponsibilityFeature();
    newActivityResponsibility.properties.uuidRoadworkActivity = this.roadWorkActivityFeature.properties.uuid;
    newActivityResponsibility.properties.responsibilityType = "PhaseLead";
    this.phaseResponsibilityFeatures.push(newActivityResponsibility);
  }

  onImplementationByThirdChange() {
    this.refreshProjectManagerUsers();
  }

  onIsOksActiveChange() {
    if (this.roadWorkActivityFeature) {
      this.roadWorkActivityFeature.properties.isOksActiveLastModified = DateHelper.getNormalizedDateNow(); // avoid date change due to timezone, see date-helper.normalizeDate
    }
  }

  comparePhase = (a: any, b: any) =>
    a?.phase === b?.phase;

  switchRoadConditionInfo() {
    this.showRoadConditionInfo = !this.showRoadConditionInfo;
  }
}


