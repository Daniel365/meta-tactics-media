import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { SKILL_SURFACES } from '../skill.entity';

export class InstallSkillDto {
  @IsIn(['github'])
  source!: 'github';

  /** owner/repo 或完整 GitHub 仓库链接，服务层 parseGithubRepo 统一解析 */
  @IsString()
  @MaxLength(500)
  repo!: string;

  @IsOptional()
  @IsString()
  ref?: string;

  @IsOptional()
  @IsString()
  subdir?: string;
}

/** 真实联网安装：从 raw.githubusercontent.com 拉 SKILL.md */
export class InstallGithubDto {
  /** owner/repo 或完整 GitHub 仓库链接，服务层 parseGithubRepo 统一解析 */
  @IsString()
  @MaxLength(500)
  repo!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  ref?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  subdir?: string;
}

export class RenameSkillDto {
  /** 显示名；空字符串 = 清除自定义、恢复原始 name。id/name 标识不变。 */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  displayName?: string;
}

export class UpdateSkillDto {
  @IsOptional() @IsString() @MaxLength(80) displayName?: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @IsString() @MaxLength(524288) body?: string;
}

export class CreateUserSkillDto {
  @IsString() @MaxLength(80) name!: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @IsString() @MaxLength(524288) body?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(9)
  @IsIn(SKILL_SURFACES as unknown as string[], { each: true }) surfaces?: string[];
  @IsOptional() @IsString() @MaxLength(120) workspace_id?: string;
}

export class EnableSkillDto {
  @IsBoolean()
  enabled!: boolean;
}

export class MountSkillDto {
  @IsIn(SKILL_SURFACES as unknown as string[])
  surface!: (typeof SKILL_SURFACES)[number];

  @IsBoolean()
  enabled!: boolean;
}

export class GithubSearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn(['stars', 'updated'])
  sort?: 'stars' | 'updated';

  @IsOptional()
  @IsString()
  page?: string;
}

/** 导入预览的单个候选提交项：candidateId 来自 preview，action 决定落库方式 */
export class ImportCommitItemDto {
  @IsString()
  @MaxLength(80)
  candidateId!: string;

  @IsIn(['create', 'copy', 'overwrite', 'skip'])
  action!: 'create' | 'copy' | 'overwrite' | 'skip';

  @IsOptional()
  @IsBoolean()
  enable?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(9)
  @IsIn(SKILL_SURFACES as unknown as string[], { each: true })
  mounts?: string[];
}

/** 导入提交（token 一次性）：token + 逐候选动作 */
export class CommitImportDto {
  @IsString()
  @MaxLength(120)
  token!: string;

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ImportCommitItemDto)
  items!: ImportCommitItemDto[];
}
